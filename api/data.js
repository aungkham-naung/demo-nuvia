// script to load data
import { pool, insertMessage } from "./db.js";
import { embed } from "./embed.js";

const PAGES = 20;
const SEEDS_PER_LABEL = 10;
const QUEUE_PER_LABEL = 50;

// prevent loading data if it already exists
const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM messages");
if (n > 0) {
  console.log(
    `messages already has ${n} rows. Run TRUNCATE TABLE messages; in MySQL to reload.`,
  );
  await pool.end();
  process.exit(0);
}

// helper function to shuffle an array
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const rows = [];
// get data from Hugging Face
for (let page = 0; page < PAGES; page++) {
  const url =
    "https://datasets-server.huggingface.co/rows?dataset=generalization/text_upload" +
    `&config=default&split=train&offset=${page * 100}&length=100`;
  const res = await fetch(url);
  if (!res.ok)
    throw new Error(`Hugging Face ${res.status}: ${await res.text()}`);
  const json = await res.json();
  rows.push(...json.rows.map((r) => r.row));
}
console.log(`loaded ${rows.length} rows`);

// group by label
const seen = new Set();
const byLabel = {};
for (const r of rows) {
  const text = (r.text || "").trim();
  const key = text.toLowerCase();
  if (!text || seen.has(key)) continue; // skip empty and duplicate messages
  seen.add(key);
  (byLabel[r.str_label] ??= []).push({
    sourceId: r.id,
    text,
    label: r.str_label,
  });
}

const seeds = [];
const queue = [];
for (const [label, items] of Object.entries(byLabel)) {
  shuffle(items);
  seeds.push(...items.slice(0, SEEDS_PER_LABEL));
  queue.push(
    ...items.slice(SEEDS_PER_LABEL, SEEDS_PER_LABEL + QUEUE_PER_LABEL),
  );
  console.log(`${label.padEnd(25)} ${items.length} available`);
}

// embed them and store in the database as already reviewed
const seedVectors = await embed(seeds.map((s) => s.text));
for (let i = 0; i < seeds.length; i++) {
  await insertMessage({
    sourceId: seeds[i].sourceId,
    text: seeds[i].text,
    answerLabel: seeds[i].label,
    finalLabel: seeds[i].label,
    embedding: seedVectors[i],
    status: "seed",
  });
}

// store without a vector, and gets embedded on arrival
for (const q of shuffle(queue)) {
  await insertMessage({
    sourceId: q.sourceId,
    text: q.text,
    answerLabel: q.label,
    status: "queued",
  });
}

console.log(`done: ${seeds.length} seeds, ${queue.length} queued`);
await pool.end();

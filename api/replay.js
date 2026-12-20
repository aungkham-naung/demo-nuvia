import { pool, getQueued } from "./db.js";

const COUNT = Number(process.argv[2] || 20);
const DELAY_MS = Number(process.argv[3] || 1500);
const WEBHOOK = "http://localhost:5678/webhook/new-message";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queued = await getQueued(COUNT);
console.log(`Sending ${queued.length} messages through n8n...\n`);

let correct = 0,
  flagged = 0,
  wrongFlagged = 0,
  wrongUnflagged = 0,
  failed = 0;

for (const [i, msg] of queued.entries()) {
  try {
    const res = await fetch(WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: msg.id }),
    });
    if (!res.ok) throw new Error(`n8n ${res.status}: ${await res.text()}`);
    const r = await res.json();

    const right = r.label === msg.answer_label;
    if (right) correct++;
    if (r.needsReview) flagged++;
    if (!right && r.needsReview) wrongFlagged++;
    if (!right && !r.needsReview) wrongUnflagged++;

    console.log(
      `${String(i + 1).padStart(3)}. ${right ? "✓" : "✗"} ${r.needsReview ? "⚑" : " "} ` +
        `${String(r.label).padEnd(24)} ${String(Math.round((r.confidence || 0) * 100)).padStart(3)}%  ` +
        `(key: ${msg.answer_label})  "${msg.text.slice(0, 60)}"`,
    );
  } catch (err) {
    failed++;
    console.log(
      `${String(i + 1).padStart(3)}. ! failed on #${msg.id}: ${err.message}`,
    );
  }
  await sleep(DELAY_MS);
}

const done = queued.length - failed;
console.log(`\nDone: ${done} classified, ${failed} failed`);
if (done) {
  console.log(
    `Matched the answer key: ${correct}/${done} (${Math.round((100 * correct) / done)}%)`,
  );
  console.log(`Flagged for review (⚑): ${flagged}`);
  console.log(
    `Wrong answers that WERE flagged: ${wrongFlagged}  |  wrong but NOT flagged: ${wrongUnflagged}`,
  );
}

await pool.end();

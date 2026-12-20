import { pool, getPendingWithKey, reviewMessage } from "./db.js";

const LIMIT = Number(process.argv[2] || 1000);
const pending = await getPendingWithKey(LIMIT);

let confirmed = 0,
  corrected = 0;
for (const m of pending) {
  if (m.ai_label === m.answer_label) {
    await reviewMessage(m.id, { label: m.ai_label, note: null });
    confirmed++;
  } else {
    await reviewMessage(m.id, {
      label: m.answer_label,
      note: `AI said ${m.ai_label ?? "nothing"}; the correct label is ${m.answer_label}.`,
    });
    corrected++;
  }
}

console.log(
  `Reviewed ${pending.length}: ${confirmed} confirmed, ${corrected} corrected.`,
);
console.log("They're now part of the memory the AI searches.");
await pool.end();

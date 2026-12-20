import { embed } from "./embed.js";
import { getMemory, saveResult } from "./db.js";
import { topK } from "./similarity.js";
import { classify } from "./classify.js";

export async function processMessage({ id, text }) {
  const [vector] = await embed([text]); // text to numbers
  const memory = await getMemory(); // get all reviewed messages
  const examples = topK(vector, memory, 5); // get the 5 most similar
  const result = await classify(text, examples); // classify the message using Claude

  const neighbors = examples.map((e) => ({
    id: e.id,
    label: e.final_label,
    similarity: Number(e.similarity.toFixed(3)),
  }));
  await saveResult(id, { embedding: vector, ...result, neighbors }); // save the result as pending

  return { id, text, ...result, examples };
}

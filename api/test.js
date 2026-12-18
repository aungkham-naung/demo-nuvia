import "dotenv/config";

async function embed(texts) {
  // text into vectors through Voyage - MongoDB
  const res = await fetch("https://ai.mongodb.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
    },
    body: JSON.stringify({
      input: texts,
      model: "voyage-4",
      input_type: "document",
    }),
  });
  if (!res.ok) throw new Error(`Voyage ${res.status}: ${await res.text()}`);
  const json = await res.json();
  return json.data
    .sort((a, b) => a.index - b.index)
    .map((item) => item.embedding);
}

// cosine similarity
function cosine(a, b) {
  let dot = 0,
    sumA = 0,
    sumB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    sumA += a[i] * a[i];
    sumB += b[i] * b[i];
  }
  return dot / (Math.sqrt(sumA) * Math.sqrt(sumB));
}

async function claude(prompt) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      max_tokens: 200,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}: ${await res.text()}`);
  const json = await res.json();
  return json.content[0].text;
}

const sentences = [
  "Please cancel my appointment",
  "I can't make it tomorrow",
  "What's the address of the clinic?",
];

const vecs = await embed(sentences);

console.log("dims:", vecs[0].length);
console.log("cancel vs cant-make-it: ", cosine(vecs[0], vecs[1]).toFixed(3));
console.log("cancel vs address:      ", cosine(vecs[0], vecs[2]).toFixed(3));
console.log("cant-make-it vs address:", cosine(vecs[1], vecs[2]).toFixed(3));

console.log(
  "claude:",
  await claude(
    'Label this message as cancel, reschedule, or question. Reply with one word: "Can we do Friday instead?"',
  ),
);

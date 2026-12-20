import "dotenv/config";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callOpenAI(batch, attempt = 1) {
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: "text-embedding-3-small",
      input: batch,
      dimensions: 1024,
    }),
  });

  if (res.status === 429 && attempt <= 3) {
    console.log(`OpenAI rate limit, waiting 20s (retry ${attempt}/3)...`);
    await sleep(20000);
    return callOpenAI(batch, attempt + 1);
  }
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function embed(texts) {
  const vectors = [];
  for (let i = 0; i < texts.length; i += 50) {
    const json = await callOpenAI(texts.slice(i, i + 50));
    vectors.push(
      ...json.data.sort((a, b) => a.index - b.index).map((d) => d.embedding),
    );
  }
  return vectors;
}

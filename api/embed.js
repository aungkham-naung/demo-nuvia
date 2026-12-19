export async function embed(texts) {
  const vectors = [];
  for (let i = 0; i < texts.length; i += 50) {
    // batch by 50
    const batch = texts.slice(i, i + 50);
    const res = await fetch("https://ai.mongodb.com/v1/embeddings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
      },
      body: JSON.stringify({
        input: batch,
        model: "voyage-4",
        input_type: "document",
      }),
    });

    if (!res.ok) throw new Error(`Voyage ${res.status}: ${await res.text()}`);
    const json = await res.json();
    // sort by index and map to embedding
    vectors.push(
      ...json.data
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding),
    );
  }
  return vectors;
}

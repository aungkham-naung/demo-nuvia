export function cosine(a, b) {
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

// score every item against the query, keep the k closest
export function topK(queryVector, items, k = 5) {
  return items
    .map((item) => ({
      ...item,
      similarity: cosine(queryVector, item.embedding),
    }))
    .sort((x, y) => y.similarity - x.similarity)
    .slice(0, k);
}

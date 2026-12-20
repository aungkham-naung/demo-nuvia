import "dotenv/config";
import mysql from "mysql2/promise";

export const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  connectionLimit: 5,
  allowPublicKeyRetrieval: true,
});

// Helper functions
const toVec = (arr) => JSON.stringify(arr); // returns text like "[0.1,0.2,...]"
const fromVec = (s) => (s ? JSON.parse(s) : null); // returns array like [0.1,0.2,...]

export async function insertMessage({
  sourceId = null,
  text,
  answerLabel = null,
  embedding = null,
  status = "queued",
  finalLabel = null,
}) {
  const vectorSql = embedding ? "STRING_TO_VECTOR(?)" : "NULL";
  const params = embedding
    ? [sourceId, text, answerLabel, toVec(embedding), status, finalLabel]
    : [sourceId, text, answerLabel, status, finalLabel];
  const [result] = await pool.query(
    `INSERT INTO messages (source_id, text, answer_label, embedding, status, final_label)
     VALUES (?, ?, ?, ${vectorSql}, ?, ?)`,
    params,
  );
  return result.insertId;
}

export async function getMemory() {
  const [rows] = await pool.query(
    `SELECT id, text, final_label, review_note, VECTOR_TO_STRING(embedding) AS embedding
       FROM messages
      WHERE status IN ('seed', 'reviewed') AND embedding IS NOT NULL`,
  );
  return rows.map((r) => ({ ...r, embedding: fromVec(r.embedding) }));
}

export async function getNextQueued() {
  const [rows] = await pool.query(
    `SELECT id, text, answer_label FROM messages WHERE status = 'queued' ORDER BY id LIMIT 1`,
  );
  return rows[0] || null;
}

export async function saveResult(
  id,
  { embedding, label, confidence, reason, neighbors },
) {
  await pool.query(
    `UPDATE messages
        SET embedding = STRING_TO_VECTOR(?), ai_label = ?, ai_confidence = ?, ai_reason = ?,
            neighbors = ?, status = 'pending'
      WHERE id = ?`,
    [
      toVec(embedding),
      label,
      confidence,
      reason,
      JSON.stringify(neighbors),
      id,
    ],
  );
}

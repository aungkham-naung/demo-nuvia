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
  trueLabel = null,
  embedding,
  status = "queued",
  finalLabel = null,
}) {
  const [result] = await pool.query(
    `INSERT INTO messages (source_id, text, true_label, embedding, status, final_label)
     VALUES (?, ?, ?, STRING_TO_VECTOR(?), ?, ?)`,
    [sourceId, text, trueLabel, toVec(embedding), status, finalLabel],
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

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
  source = "dataset",
}) {
  const vectorSql = embedding ? "STRING_TO_VECTOR(?)" : "NULL";
  const params = embedding
    ? [
        sourceId,
        text,
        source,
        answerLabel,
        toVec(embedding),
        status,
        finalLabel,
      ]
    : [sourceId, text, source, answerLabel, status, finalLabel];
  const [result] = await pool.query(
    `INSERT INTO messages (source_id, text, source, answer_label, embedding, status, final_label)
     VALUES (?, ?, ?, ?, ${vectorSql}, ?, ?)`,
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

export async function getMessage(id) {
  const [rows] = await pool.query(
    `SELECT id, text, source, ai_label, ai_confidence, ai_reason, neighbors, status,
            final_label, review_note, created_at, reviewed_at
       FROM messages WHERE id = ?`,
    [id],
  );
  return rows[0] || null;
}

// the text and reviewer note behind a message's neighbors
export async function getMessagesByIds(ids) {
  if (!ids.length) return [];
  const [rows] = await pool.query(
    `SELECT id, text, review_note FROM messages WHERE id IN (?)`,
    [ids],
  );
  return rows;
}

export async function getNextQueuedDatasetId() {
  const [rows] = await pool.query(
    `SELECT id FROM messages WHERE status = 'queued' AND source = 'dataset' ORDER BY id LIMIT 1`,
  );
  return rows[0]?.id ?? null;
}

// every message the AI has labeled (no seeds). Includes the answer key: server-side only.
export async function getClassifiedMessages() {
  const [rows] = await pool.query(
    `SELECT source, ai_label, ai_confidence, status, final_label, answer_label
       FROM messages WHERE status IN ('pending', 'reviewed')`,
  );
  return rows;
}

export async function listMessages(status = "pending") {
  const [rows] = await pool.query(
    `SELECT id, text, source, ai_label, ai_confidence, ai_reason, status, final_label, review_note, created_at, reviewed_at
       FROM messages WHERE status = ?
      ORDER BY ai_confidence ASC, id DESC
      LIMIT 200`,
    [status],
  );
  return rows;
}

export async function reviewMessage(id, { label, note }) {
  await pool.query(
    `UPDATE messages
        SET status = 'reviewed', final_label = ?, review_note = ?, reviewed_at = NOW()
      WHERE id = ?`,
    [label, note || null, id],
  );
}

export async function getQueued(limit = 20) {
  const [rows] = await pool.query(
    `SELECT id, text, answer_label FROM messages WHERE status = 'queued' ORDER BY id LIMIT ?`,
    [limit],
  );
  return rows;
}

export async function getPendingWithKey(limit = 1000) {
  const [rows] = await pool.query(
    `SELECT id, text, ai_label, answer_label FROM messages
      WHERE status = 'pending' AND source = 'dataset' AND answer_label IS NOT NULL
      ORDER BY id LIMIT ?`,
    [limit],
  );
  return rows;
}

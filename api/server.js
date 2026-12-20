import express from "express";
import path from "node:path";
import {
  insertMessage,
  getMessage,
  getMessagesByIds,
  getNextQueuedDatasetId,
  getClassifiedMessages,
  listMessages,
  reviewMessage,
} from "./db.js";
import { processMessage } from "./pipeline.js";
import { LABELS } from "./classify.js";

const app = express();
app.use(express.json());
app.use(express.static(path.join(import.meta.dirname, "public"))); // the review page

const CONFIDENCE_THRESHOLD = 0.8; // below this, a human should look first
const N8N_WEBHOOK_URL =
  process.env.N8N_WEBHOOK_URL || "http://localhost:5678/webhook/new-message";

// flagged = the AI gave no label, or isn't confident enough
const isFlagged = (m) => !m.ai_label || m.ai_confidence < CONFIDENCE_THRESHOLD;

// an error that carries its HTTP status, e.g. httpError(404, "message not found")
const httpError = (status, message) =>
  Object.assign(new Error(message), { status });

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  });

// Shared by POST /classify and the direct fallback in /intake, so both answer the same way
async function classifyMessage({ id, text }) {
  let source;

  if (id) {
    const msg = await getMessage(id);
    if (!msg) throw httpError(404, "message not found");
    if (msg.status !== "queued") {
      return {
        id,
        alreadyProcessed: true,
        label: msg.ai_label,
        confidence: msg.ai_confidence,
      };
    }
    text = msg.text;
    source = msg.source;
  } else if (text?.trim()) {
    text = text.trim();
    source = "manual";
    id = await insertMessage({ text, source });
  } else {
    throw httpError(400, 'send { "id": ... } or { "text": "..." }');
  }

  const r = await processMessage({ id, text });
  return {
    id,
    source,
    text,
    label: r.label,
    confidence: r.confidence,
    reason: r.reason,
    needsReview: !r.label || r.confidence < CONFIDENCE_THRESHOLD,
    similar: r.examples.map((e) => ({
      id: e.id,
      text: e.text,
      label: e.final_label,
      similarity: Number(e.similarity.toFixed(3)),
    })),
  };
}

app.post(
  "/classify",
  wrap(async (req, res) => {
    res.json(await classifyMessage(req.body || {}));
  }),
);

// ---- intake: messages come in through n8n, like a real integration ----

async function sendThroughN8n(body) {
  let res = null;
  try {
    res = await fetch(N8N_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // n8n isn't running
  }

  // Down, or up without the workflow (404): the message never reached us,
  // so classifying it directly can't create a duplicate.
  if (!res || res.status === 404) {
    return { ...(await classifyMessage(body)), via: "direct" };
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw httpError(502, data.message || `n8n responded ${res.status}`);
  return { ...data, via: "n8n" };
}

app.post(
  "/intake",
  wrap(async (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    if (!text) throw httpError(400, "text is required");
    res.json(await sendThroughN8n({ text }));
  }),
);

// "simulate incoming message": the next dataset message nobody has classified yet
app.post(
  "/intake/next",
  wrap(async (req, res) => {
    const id = await getNextQueuedDatasetId();
    if (!id) throw httpError(404, "no queued messages left");
    res.json(await sendThroughN8n({ id }));
  }),
);

// ---- review ----

// review queue
app.get(
  "/messages",
  wrap(async (req, res) => {
    const rows = await listMessages(req.query.status || "pending");
    res.json(rows.map((m) => ({ ...m, flagged: isFlagged(m) })));
  }),
);

// one message, plus the 5 reviewed examples the AI saw when it decided
app.get(
  "/messages/:id",
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const msg = Number.isInteger(id) ? await getMessage(id) : null;
    if (!msg) throw httpError(404, "message not found");

    const neighbors = msg.neighbors || [];
    const found = await getMessagesByIds(neighbors.map((n) => n.id));
    const byId = new Map(found.map((m) => [m.id, m]));
    const similar = neighbors.map((n) => ({
      ...n, // id, label, similarity
      text: byId.get(n.id)?.text ?? null,
      review_note: byId.get(n.id)?.review_note ?? null,
    }));

    res.json({ ...msg, flagged: isFlagged(msg), similar });
  }),
);

// human review
app.post(
  "/messages/:id/review",
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const { correct, label, note } = req.body || {};
    const msg = await getMessage(id);

    if (!msg) return res.status(404).json({ error: "message not found" });
    if (msg.status !== "pending")
      return res
        .status(409)
        .json({ error: `message is ${msg.status}, not pending` });

    if (correct) {
      if (!msg.ai_label)
        return res
          .status(400)
          .json({ error: "AI gave no label, so pick one instead" });
      await reviewMessage(id, { label: msg.ai_label, note });
    } else {
      if (!LABELS.includes(label))
        return res
          .status(400)
          .json({ error: `label must be one of: ${LABELS.join(", ")}` });
      if (!note?.trim())
        return res.status(400).json({
          error: "say why it was wrong; that note is what teaches the AI",
        });
      await reviewMessage(id, { label, note: note.trim() });
    }

    res.json(await getMessage(id));
  }),
);

// ---- metrics (seed rows are excluded everywhere) ----

// part.length / whole.length, or null when there's nothing to measure
const share = (part, whole) => (whole.length ? part.length / whole.length : null);

function topConfusions(corrected, n) {
  const byPair = new Map();
  for (const m of corrected) {
    const key = `${m.ai_label} → ${m.final_label}`;
    const pair = byPair.get(key) || {
      from: m.ai_label,
      to: m.final_label,
      count: 0,
    };
    pair.count++;
    byPair.set(key, pair);
  }
  return [...byPair.values()].sort((a, b) => b.count - a.count).slice(0, n);
}

app.get(
  "/metrics",
  wrap(async (req, res) => {
    const classified = await getClassifiedMessages(); // pending + reviewed
    const pending = classified.filter((m) => m.status === "pending");
    const reviewed = classified.filter((m) => m.status === "reviewed");
    const aiRight = reviewed.filter((m) => m.ai_label === m.final_label);
    const aiWrong = reviewed.filter((m) => m.ai_label !== m.final_label);
    const datasetLabeled = classified.filter(
      (m) => m.source === "dataset" && m.ai_label,
    );

    res.json({
      reviewed: reviewed.length,
      aiAccuracy: share(aiRight, reviewed),
      pending: pending.length,
      pendingFlagged: pending.filter(isFlagged).length,
      reviewLoad: share(classified.filter(isFlagged), classified),
      flagCatchRate: share(aiWrong.filter(isFlagged), aiWrong),
      topConfusions: topConfusions(aiWrong, 3),
      // against the dataset's answer key, which never leaves the server
      datasetAgreement: share(
        datasetLabeled.filter((m) => m.ai_label === m.answer_label),
        datasetLabeled,
      ),
    });
  }),
);

const PORT = Number(process.env.PORT || 4000);
app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));

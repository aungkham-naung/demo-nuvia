import express from "express";
import {
  insertMessage,
  getMessage,
  listMessages,
  reviewMessage,
} from "./db.js";
import { processMessage } from "./pipeline.js";
import { LABELS } from "./classify.js";

const app = express();
app.use(express.json());

const CONFIDENCE_THRESHOLD = 0.8; // below this, a human should look first

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: err.message });
  });

app.post(
  "/classify",
  wrap(async (req, res) => {
    let { id, text } = req.body || {};
    let source;

    if (id) {
      const msg = await getMessage(id);
      if (!msg) return res.status(404).json({ error: "message not found" });
      if (msg.status !== "queued") {
        return res.json({
          id,
          alreadyProcessed: true,
          label: msg.ai_label,
          confidence: msg.ai_confidence,
        });
      }
      text = msg.text;
      source = msg.source;
    } else if (text?.trim()) {
      text = text.trim();
      source = "manual";
      id = await insertMessage({ text, source });
    } else {
      return res
        .status(400)
        .json({ error: 'send { "id": ... } or { "text": "..." }' });
    }

    const r = await processMessage({ id, text });
    res.json({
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
    });
  }),
);

// review queue
app.get(
  "/messages",
  wrap(async (req, res) => {
    res.json(await listMessages(req.query.status || "pending"));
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

const PORT = Number(process.env.PORT || 4000);
app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));

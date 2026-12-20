import "dotenv/config";

export const LABELS = [
  "appointments.cancel",
  "appointments.reschedule",
  "appointments.confirm",
  "appointments.late",
  "general.question",
  "general.ack",
  "none",
];

const RULEBOOK = `You sort text messages that clients send to a business about their appointments.
Pick exactly ONE label for each message.

LABELS
- appointments.cancel: They won't come and are NOT asking for a new time right now. "I'll call to rebook later" still counts as cancel.
- appointments.reschedule: They want a different day or time, or ask what other times are open. If they say "cancel" but also ask for a new time, it's reschedule.
- appointments.confirm: They're confirming they'll be there, or say they're on the way.
- appointments.late: They're coming but running late.
- general.question: A question about their appointment or the business (address, time, whether it's still on) that doesn't ask to change anything.
- general.ack: Just acknowledging: "ok", "thanks", "got it", with no other request.
- none: Not about an appointment: wrong number, unrelated text, spam, or just saying who they are.

TIE-BREAKERS
1. A request to change the DAY or TIME beats a question. "Can we move it to 4?" is reschedule. Asking to add or change a service is a question.
2. Coming late is late, not confirm.
3. Thanks plus a real request: label the request, not the thanks.
4. Placeholders like {time} or {id} stand in for real values. Ignore the brackets.
5. Messages in other languages: label by meaning.

PAST EXAMPLES
You'll see similar past messages a human reviewer already checked. Treat them as precedent. If a reviewer note explains a correction, follow it unless it clearly doesn't apply.

OUTPUT
Reply with JSON only:
{"label": "<one label from the list>", "confidence": <0 to 1>, "reason": "<one short sentence>"}
If the message could reasonably fit two labels, set confidence below 0.6.`;

function buildUserMessage(text, examples) {
  const lines = examples.map((ex, i) => {
    let line = `${i + 1}. "${ex.text}" → ${ex.final_label}`;
    if (ex.review_note) line += `\n   Reviewer note: ${ex.review_note}`;
    return line;
  });
  return `Similar messages a reviewer already checked:\n${lines.join("\n")}\n\nNew message:\n"${text}"`;
}

export async function classify(text, examples) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      max_tokens: 300,
      thinking: { type: "disabled" },
      system: RULEBOOK,
      messages: [{ role: "user", content: buildUserMessage(text, examples) }],
    }),
  });
  if (!res.ok) throw new Error(`Claude ${res.status}: ${await res.text()}`);
  const json = await res.json();

  // find the text block instead of assuming it's first
  const raw = json.content.find((b) => b.type === "text")?.text ?? "";

  // pull the JSON out even if Claude wraps it in extra text, then check the label is real
  let parsed = null;
  try {
    parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {}
  if (!parsed || !LABELS.includes(parsed.label)) {
    return {
      label: null,
      confidence: 0,
      reason: `No valid label from Claude: ${raw.slice(0, 200)}`,
    };
  }

  const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
  return { label: parsed.label, confidence, reason: parsed.reason || "" };
}

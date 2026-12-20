// Review page. Plain JS, no build step; it only talks to our own API.

const POLL_MS = 3000;

// Display names, in the same order as LABELS on the server: keys 1–7 pick them
const LABEL_NAMES = {
  "appointments.cancel": "Cancel",
  "appointments.reschedule": "Reschedule",
  "appointments.confirm": "Confirm",
  "appointments.late": "Late",
  "general.question": "Question",
  "general.ack": "Ack",
  none: "Other",
};
const LABELS = Object.keys(LABEL_NAMES);

// Inline SVG icons (paths from Lucide, ISC license), so the page works offline
const ICONS = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  allClear: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  shuffle:
    '<path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h1.97a4 4 0 0 0 3.3-1.7l5.45-7.6a4 4 0 0 1 3.3-1.7H22"/><path d="M2 6h1.97a4 4 0 0 1 3.6 2.2"/><path d="M22 18h-6.04a4 4 0 0 1-3.3-1.8l-.36-.45"/>',
};

const TABLE_HEADS = {
  pending: ["", "Message", "AI label", "Confidence"],
  reviewed: ["", "Message", "Final label", "AI"],
};

const state = {
  view: "pending", // which list is showing: "pending" or "reviewed"
  lists: { pending: [], reviewed: [] },
  loaded: { pending: false, reviewed: false },
  ghosts: [], // messages being classified right now
  selectedId: null, // a message id, or a ghost's key
  details: new Map(), // id -> promise of GET /messages/:id
  reviewedIds: new Set(), // reviewed on this page: kept out of pending even if a poll is stale
  wrongMode: false, // "No, change it" is open: pick a label and say why
  pickedLabel: null,
  saving: false,
};

// ---------- helpers ----------

const $ = (selector) => document.querySelector(selector);

// Message text is user input, so everything that goes into innerHTML passes through esc()
function esc(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (c) => entities[c]);
}

// The dataset's text is tokenized ("awesome , ca n't wait"). Tidy it for display only:
// the stored text, and what the AI sees, stay as they are.
function tidy(text) {
  return String(text ?? "")
    .replace(/ (n't|'s|'re|'ve|'ll|'d|'m)\b/gi, "$1") // ca n't → can't, I 'm → I'm
    .replace(/\b(gon|wan|got) (na|ta)\b/gi, "$1$2") // gon na → gonna
    .replace(/ ([.,!?])/g, "$1") // wait . → wait.
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")")
    .replace(/(\w)\{/g, "$1 {"); // me{phone_number} → me {phone_number}
}

// AI reasons and notes sometimes name labels by id ("general.ack", "none"): show display names.
// "none of …" is ordinary English, so it's left alone.
function withLabelNames(text) {
  return String(text ?? "")
    .replace(/\b(?:appointments|general)\.[a-z]+\b/g, (id) => LABEL_NAMES[id] ?? id)
    .replace(/\bnone\b(?! of\b)/g, LABEL_NAMES.none);
}

// auto-review.js writes notes like "AI said X; the correct label is Y."
const isAutoNote = (note) => /^AI said .+; the correct label is /.test(note);

const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const pct = (share) => (share == null ? "–" : `${Math.round(share * 100)}%`);
const labelName = (label) => LABEL_NAMES[label] ?? label;
const isGhost = (id) => typeof id === "string";

async function api(path, body) {
  const options =
    body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- small pieces of markup ----------

// a label: colored dot + name
function labelTag(label, size = "") {
  if (!label) return `<span class="label-tag no-label ${size}">No label</span>`;
  return `<span class="label-tag ${size}" data-label="${esc(label)}">${esc(labelName(label))}</span>`;
}

function resultHtml(m, long = false) {
  const right = m.ai_label === m.final_label;
  const text = long ? (right ? "AI was right" : "AI was wrong") : right ? "Right" : "Wrong";
  return `<span class="result ${right ? "right" : "wrong"}">${icon(right ? "check" : "x")}${text}</span>`;
}

function noteHtml(note, className) {
  const autoTag = isAutoNote(note)
    ? '<span class="tag note-tag" title="Written by auto-review.js from the dataset answer key">Auto</span>'
    : "";
  return `<p class="${className}"><strong>Reviewer note</strong>${autoTag}${esc(withLabelNames(note))}</p>`;
}

const typedTag = (m) => (m.source === "manual" ? '<span class="tag" title="Typed on this page">Typed</span>' : "");

// ---------- queue ----------

function visibleItems() {
  const items = [...state.lists[state.view]];
  if (state.view === "pending") {
    // flagged first, then least confident, then newest
    return items.sort((a, b) => b.flagged - a.flagged || a.ai_confidence - b.ai_confidence || b.id - a.id);
  }
  // reviewed: newest review first
  return items.sort((a, b) => new Date(b.reviewed_at) - new Date(a.reviewed_at));
}

function rowHtml(m) {
  const message = `<span class="row-message"><span class="row-text">${esc(tidy(m.text))}</span>${typedTag(m)}</span>`;
  if (state.view === "reviewed") {
    return `<span></span>${message}${labelTag(m.final_label)}${resultHtml(m)}`;
  }
  const flag = m.flagged ? `<span class="row-flag" title="Flagged: the AI wasn't confident">${icon("flag")}</span>` : "<span></span>";
  return `
    ${flag}
    ${message}
    ${labelTag(m.ai_label)}
    <span class="row-value ${m.flagged ? "low" : ""}">${pct(m.ai_confidence ?? 0)}</span>`;
}

function renderTableHead() {
  $("#table-head").innerHTML = TABLE_HEADS[state.view]
    .map((title, i) => `<span class="${i === 3 ? "num" : ""}">${title}</span>`)
    .join("");
}

// Updates the list in place (keyed by id) so rows can slide in and out
function renderQueue({ animate = true } = {}) {
  const queue = $("#queue");
  const items = visibleItems();
  const rows = new Map([...queue.querySelectorAll(".row:not(.removing)")].map((el) => [Number(el.dataset.id), el]));
  const ids = new Set(items.map((m) => m.id));

  for (const [id, el] of rows) if (!ids.has(id)) removeRow(el);

  let previous = null;
  for (const m of items) {
    let el = rows.get(m.id);
    const isNew = !el;
    if (isNew) {
      el = document.createElement("li");
      el.className = "row";
      el.dataset.id = m.id;
    }
    const html = `<div class="row-inner">${rowHtml(m)}</div>`;
    if (el.renderedHtml !== html) {
      el.innerHTML = html;
      el.renderedHtml = html;
      el.title = tidy(m.text);
    }
    el.classList.toggle("selected", m.id === state.selectedId);

    const expected = nextRowAfter(previous);
    if (el !== expected) queue.insertBefore(el, expected);
    if (isNew && animate) slideIn(el);
    previous = el;
  }

  renderQueueEmpty(items.length === 0);
}

// the first row after `el` that isn't on its way out
function nextRowAfter(el) {
  let next = el ? el.nextElementSibling : $("#queue").firstElementChild;
  while (next?.classList.contains("removing")) next = next.nextElementSibling;
  return next;
}

function renderQueueEmpty(isEmpty) {
  const box = $("#queue-empty");
  box.hidden = !isEmpty || !state.loaded[state.view] || state.ghosts.length > 0;
  box.innerHTML = state.view === "pending" ? `${icon("allClear")}Nothing to review` : "Nothing reviewed yet";
}

function slideIn(el) {
  el.classList.add("fresh");
  const height = `${el.offsetHeight}px`;
  el.animate([{ height: "0px", opacity: 0 }, { height, opacity: 1 }], { duration: 300, easing: "cubic-bezier(.2,.7,.3,1)" });
}

function removeRow(el) {
  if (!el) return;
  el.classList.add("removing");
  const height = `${el.offsetHeight}px`;
  el.animate(
    [
      { height, opacity: 1, transform: "none" },
      { height: "0px", opacity: 0, transform: "translateX(24px)" },
    ],
    { duration: 240, easing: "ease-in" },
  ).finished.then(() => el.remove());
}

function rowFor(id) {
  const attribute = isGhost(id) ? "data-key" : "data-id";
  return document.querySelector(`.row[${attribute}="${id}"]:not(.removing)`);
}

// A placeholder row while a message is being classified
function addGhostRow(ghost) {
  const el = document.createElement("li");
  el.className = "row ghost";
  el.dataset.key = ghost.key;
  el.innerHTML = `
    <div class="row-inner">
      <span class="spinner"></span>
      <span class="row-message">${
        ghost.text ? `<span class="row-text">${esc(ghost.text)}</span>${typedTag({ source: "manual" })}` : '<span class="skeleton line"></span>'
      }</span>
      <span class="row-classifying">Classifying…</span>
      <span></span>
    </div>`;
  $("#ghosts").prepend(el);
  slideIn(el);
  $("#queue-empty").hidden = true;
}

// ---------- selection ----------

function selectedMessage() {
  const id = state.selectedId;
  return isGhost(id) ? state.ghosts.find((g) => g.key === id) : state.lists[state.view].find((m) => m.id === id);
}

function select(id) {
  if (id === state.selectedId) return;
  state.selectedId = id;
  state.wrongMode = false;
  state.pickedLabel = null;

  for (const el of document.querySelectorAll(".row.selected")) el.classList.remove("selected");
  const row = rowFor(id);
  row?.classList.add("selected");
  row?.scrollIntoView({ block: "nearest" });

  renderDetail();
  if (typeof id === "number") {
    showSimilar(id);
    prefetchAround(id);
  }
}

function moveSelection(step) {
  const items = visibleItems();
  if (!items.length) return;
  const i = items.findIndex((m) => m.id === state.selectedId);
  const next = i === -1 ? 0 : Math.min(items.length - 1, Math.max(0, i + step));
  select(items[next].id);
}

// the message next to `id` in the list (below it, or above if it's last)
function neighborId(id) {
  const items = visibleItems();
  const i = items.findIndex((m) => m.id === id);
  if (i === -1) return null;
  return (items[i + 1] ?? items[i - 1])?.id ?? null;
}

// After the list changes: if the selected message is gone, select its neighbor
function keepSelectionValid(fallbackId) {
  if (isGhost(state.selectedId)) return;
  const items = visibleItems();
  if (items.some((m) => m.id === state.selectedId)) return;
  const fallback = items.find((m) => m.id === fallbackId) ?? items[0];
  select(fallback?.id ?? null);
}

// ---------- detail ----------

function renderDetail() {
  const pane = $("#detail");
  const m = selectedMessage();
  if (!m) {
    pane.innerHTML = '<div class="detail-empty">Select a message</div>';
    return;
  }
  pane.innerHTML = m.ghost ? ghostDetailHtml(m) : detailHtml(m);
  pane.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], {
    duration: 160,
    easing: "ease-out",
  });
}

function detailHtml(m) {
  const percent = Math.round((m.ai_confidence ?? 0) * 100);
  const status =
    state.view === "reviewed"
      ? '<span class="pill neutral">Reviewed</span>'
      : m.flagged
        ? `<span class="pill flagged" title="The AI wasn't confident, so a human should check">${icon("flag")}Flagged</span>`
        : "";
  return `
    <div class="detail-scroll">
      <div class="detail-inner">
        <div class="detail-meta">
          <span>#${m.id}</span><span aria-hidden="true">·</span>
          <span>${m.source === "manual" ? "Typed message" : "Dataset message"}</span>
          ${status}
        </div>
        <p class="message">${esc(tidy(m.text))}</p>

        <section class="section">
          <h2 class="section-title">AI suggestion</h2>
          <div class="suggestion">
            ${labelTag(m.ai_label, "lg")}
            <span class="confidence ${m.flagged ? "low" : ""}">
              <span class="meter"><i style="width:${percent}%"></i></span><strong>${percent}%</strong>confidence
            </span>
          </div>
          ${m.ai_reason ? `<p class="reason">${esc(withLabelNames(m.ai_reason))}</p>` : ""}
        </section>

        <section class="section" id="similar">${similarSkeleton()}</section>
      </div>
    </div>
    ${state.view === "pending" ? reviewFormHtml(m) : outcomeHtml(m)}`;
}

function ghostDetailHtml(ghost) {
  return `
    <div class="detail-scroll">
      <div class="detail-inner">
        <div class="detail-meta"><span>${ghost.text ? "Typed message" : "Dataset message"}</span></div>
        ${
          ghost.text
            ? `<p class="message">${esc(ghost.text)}</p>`
            : '<span class="skeleton text"></span><span class="skeleton text short"></span>'
        }
        <section class="section">
          <h2 class="section-title">AI suggestion</h2>
          <div class="classifying"><span class="spinner"></span>Classifying…</div>
        </section>
        <section class="section">${similarSkeleton()}</section>
      </div>
    </div>`;
}

const similarTitle = () => `
  <div class="section-head">
    <h2 class="section-title">Similar reviewed messages</h2>
    <span class="section-hint">The AI used these as examples</span>
  </div>`;

function similarSkeleton() {
  return similarTitle() + '<span class="skeleton row-shape"></span>'.repeat(5);
}

function similarHtml(similar) {
  if (!similar.length) return `${similarTitle()}<p class="section-hint">None yet</p>`;
  const rows = similar.map(
    (ex) => `
      <li class="similar-row">
        <span class="similar-text">${esc(tidy(ex.text))}</span>
        ${labelTag(ex.label)}
        <span class="similar-score">${Math.round(ex.similarity * 100)}%</span>
        ${ex.review_note ? noteHtml(ex.review_note, "similar-note") : ""}
      </li>`,
  );
  return `
    ${similarTitle()}
    <div class="similar-head"><span>Message</span><span>Label</span><span class="num">Similarity</span></div>
    <ol class="similar">${rows.join("")}</ol>`;
}

// GET /messages/:id, cached; a failed request is forgotten so it can be retried
function fetchDetail(id) {
  if (!state.details.has(id)) {
    const request = api(`/messages/${id}`);
    request.catch(() => state.details.delete(id));
    state.details.set(id, request);
  }
  return state.details.get(id);
}

async function showSimilar(id) {
  let detail = null;
  try {
    detail = await fetchDetail(id);
  } catch {}
  const box = $("#similar");
  if (state.selectedId !== id || !box) return;
  box.innerHTML = detail
    ? similarHtml(detail.similar)
    : `${similarTitle()}<p class="inline-error">${icon("alert")}Couldn't load similar messages</p>`;
}

// so J/K feels instant
function prefetchAround(id) {
  const items = visibleItems();
  const i = items.findIndex((m) => m.id === id);
  for (const m of [items[i + 1], items[i - 1]]) if (m) fetchDetail(m.id).catch(() => {});
}

// ---------- review ----------

function reviewFormHtml(m) {
  const options = LABELS.map((label, i) =>
    label === m.ai_label
      ? ""
      : `<button class="label-option" data-action="pick" data-label="${label}"><span class="dot"></span>${labelName(label)}<kbd>${i + 1}</kbd></button>`,
  );
  const question = m.ai_label ? `Is ${labelTag(m.ai_label)} the right label?` : "The AI couldn't pick a label.";
  return `
    <footer class="review-bar" id="review">
      <div class="review-inner">
        <div class="review-main">
          <p class="review-question">${question}</p>
          <div class="review-actions">
            <button class="btn btn-secondary" data-action="wrong">${m.ai_label ? "No, change it" : "Choose a label"}<kbd>N</kbd></button>
            ${m.ai_label ? '<button class="btn btn-primary" data-action="correct">Yes, correct<kbd>Y</kbd></button>' : ""}
          </div>
        </div>
        <div class="wrong-form" inert>
          <div class="wrong-form-inner">
            <div class="field">
              <span class="field-label">Correct label</span>
              <div class="label-options">${options.join("")}</div>
            </div>
            <div class="field">
              <label class="field-label" for="note">Why was it wrong?<span>The AI reads this note next time</span></label>
              <div class="note-row">
                <input id="note" class="note" placeholder="e.g. Asking for another day means reschedule" autocomplete="off" />
                <button class="btn btn-primary" data-action="submit">Save correction<kbd>↵</kbd></button>
              </div>
            </div>
          </div>
        </div>
        <p class="inline-error" id="review-error" role="alert"></p>
      </div>
    </footer>`;
}

function outcomeHtml(m) {
  return `
    <footer class="review-bar">
      <div class="review-inner outcome">
        ${resultHtml(m, true)}
        <span class="outcome-label">Final label ${labelTag(m.final_label)}</span>
        ${m.review_note ? noteHtml(m.review_note, "outcome-note") : ""}
      </div>
    </footer>`;
}

function setWrongMode(on) {
  const review = $("#review");
  if (!review) return;
  state.wrongMode = on;
  review.classList.toggle("wrong", on);
  review.querySelector(".wrong-form").inert = !on;
  review.querySelector('[data-action="wrong"]').classList.toggle("active", on);
  if (!on) {
    state.pickedLabel = null;
    markPickedLabel();
    $("#note").blur();
  }
  showReviewError("");
}

function pickLabel(label) {
  const m = selectedMessage();
  if (!$("#review") || !m || label === m.ai_label) return;
  setWrongMode(true);
  state.pickedLabel = label;
  markPickedLabel();
  $("#note").focus();
}

function markPickedLabel() {
  for (const el of document.querySelectorAll(".label-option")) {
    el.classList.toggle("picked", el.dataset.label === state.pickedLabel);
  }
}

function showReviewError(message) {
  const el = $("#review-error");
  if (el) el.innerHTML = message ? `${icon("alert")}${esc(message)}` : "";
}

function reviewCorrect() {
  if (state.wrongMode) setWrongMode(false);
  submitReview({ correct: true });
}

function submitWrong() {
  if (!state.wrongMode) return;
  if (!state.pickedLabel) return nudge($(".label-options"));
  // the API checks the note, so its own message shows up if it's missing
  submitReview({ correct: false, label: state.pickedLabel, note: $("#note").value });
}

async function submitReview(body) {
  const m = selectedMessage();
  if (!m || m.ghost || state.view !== "pending" || state.saving) return;
  state.saving = true;

  // optimistic: the row starts leaving before the server answers
  const row = rowFor(m.id);
  row?.classList.add("saving");
  $("#detail").classList.add("saving");

  try {
    await api(`/messages/${m.id}/review`, body);
    const nextId = neighborId(m.id);
    state.reviewedIds.add(m.id);
    state.details.delete(m.id);
    state.lists.pending = state.lists.pending.filter((x) => x.id !== m.id);
    renderQueue();
    select(nextId);
    refresh(); // metrics
  } catch (err) {
    row?.classList.remove("saving");
    showReviewError(err.message);
  } finally {
    state.saving = false;
    $("#detail").classList.remove("saving");
  }
}

function nudge(el) {
  el?.animate(
    [{ transform: "none" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" }, { transform: "none" }],
    { duration: 240 },
  );
}

// ---------- intake: type a message, or simulate one from the dataset ----------

let ghostCount = 0;

async function intake(path, body, text = "") {
  if (state.view !== "pending") setView("pending");
  $("#intake-input").blur(); // hand the keyboard back to the shortcuts
  showIntakeError("");

  const ghost = { ghost: true, key: `ghost-${++ghostCount}`, text };
  state.ghosts.push(ghost);
  addGhostRow(ghost);
  select(ghost.key);

  let newId = null;
  try {
    const result = await api(path, body);
    $("#route").hidden = result.via !== "direct";
    newId = result.id;
    await refresh();
  } catch (err) {
    showIntakeError(err.message);
  }

  state.ghosts = state.ghosts.filter((g) => g !== ghost);
  removeRow(rowFor(ghost.key));

  const items = visibleItems();
  if (items.some((m) => m.id === newId)) select(newId);
  else if (state.selectedId === ghost.key) select(items[0]?.id ?? null);
  renderQueueEmpty(items.length === 0);
}

let intakeErrorTimer;
function showIntakeError(message) {
  const el = $("#intake-error");
  el.innerHTML = message ? `${icon("alert")}${esc(message)}` : "";
  clearTimeout(intakeErrorTimer);
  if (message) intakeErrorTimer = setTimeout(() => showIntakeError(""), 6000);
}

// ---------- loading lists and metrics ----------

let refreshChain = Promise.resolve();

// Refreshes run one after another, so an older response never overwrites a newer one
function refresh() {
  refreshChain = refreshChain.then(loadAndRender);
  return refreshChain;
}

async function loadAndRender() {
  const view = state.view;
  try {
    const [list, metrics] = await Promise.all([api(`/messages?status=${view}`), api("/metrics")]);
    $("#offline").hidden = true;
    renderMetrics(metrics);
    if (view !== state.view) return; // switched tabs meanwhile

    const fallbackId = neighborId(state.selectedId);
    const animate = state.loaded[view]; // the first load of a list doesn't slide in
    state.loaded[view] = true;
    state.lists[view] = view === "pending" ? list.filter((m) => !state.reviewedIds.has(m.id)) : list;
    renderQueue({ animate });
    keepSelectionValid(fallbackId);
  } catch {
    $("#offline").hidden = false;
  }
}

function setView(view) {
  if (state.view === view) return;
  state.view = view;
  for (const tab of document.querySelectorAll(".tab")) tab.classList.toggle("active", tab.dataset.view === view);
  renderTableHead();
  $("#ghosts").hidden = view !== "pending";
  $("#queue").innerHTML = "";
  state.loaded[view] = false; // no slide-in for a whole list at once
  state.selectedId = undefined; // forces select() below to render
  renderQueue({ animate: false });
  select(visibleItems()[0]?.id ?? null);
  return refresh();
}

function renderMetrics(m) {
  setMetric("accuracy", pct(m.aiAccuracy));
  setMetric("flagged", m.pendingFlagged);
  setMetric("load", pct(m.reviewLoad));
  setMetric("catch", pct(m.flagCatchRate));
  setMetric("agreement", pct(m.datasetAgreement));
  $('[data-count="pending"]').textContent = m.pending;
  $('[data-count="reviewed"]').textContent = m.reviewed;

  $("#stat-accuracy").title = m.reviewed
    ? `The AI's label was kept on ${Math.round(m.aiAccuracy * m.reviewed)} of ${m.reviewed} reviewed messages`
    : "Nothing reviewed yet";

  const confusions = m.topConfusions.map(
    (c) => `<li>${labelTag(c.from)}${icon("arrow")}${labelTag(c.to)}<span class="count">${c.count}×</span></li>`,
  );
  $("#confusions").innerHTML = confusions.join("") || "<li>None yet</li>";
}

// sets a number, with a small tick when it changes
function setMetric(name, value) {
  const el = document.querySelector(`[data-metric="${name}"]`);
  const text = String(value);
  if (el.textContent === text) return;
  const isFirst = el.textContent === "–";
  el.textContent = text;
  if (!isFirst) {
    el.animate([{ opacity: 0.2, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], {
      duration: 350,
      easing: "ease-out",
    });
  }
}

function toggleMetrics(open = $("#metrics-more").hidden) {
  $("#metrics-more").hidden = !open;
  $("#metrics-toggle").setAttribute("aria-expanded", open);
}

// ---------- keyboard ----------

const SHORTCUTS = {
  "/": () => $("#intake-input").focus(),
  j: () => moveSelection(1),
  arrowdown: () => moveSelection(1),
  k: () => moveSelection(-1),
  arrowup: () => moveSelection(-1),
  y: () => reviewCorrect(),
  n: () => setWrongMode(!state.wrongMode),
  enter: () => submitWrong(),
};

function onKeydown(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target;

  if (e.key === "Escape") {
    if (target.matches("input")) target.blur();
    else if (!$("#metrics-more").hidden) toggleMetrics(false);
    else setWrongMode(false);
    return;
  }
  if (target.matches("input")) {
    if (e.key === "Enter" && target.id === "note") {
      e.preventDefault();
      submitWrong();
    }
    return; // anything else is typing
  }
  if (target.closest("button") && (e.key === "Enter" || e.key === " ")) return; // the button handles it

  const action = /^[1-7]$/.test(e.key) ? () => pickLabel(LABELS[Number(e.key) - 1]) : SHORTCUTS[e.key.toLowerCase()];
  if (action) {
    // also stops the key from being typed into an input the action focuses
    e.preventDefault();
    action();
  }
}

// ---------- wiring ----------

function bindEvents() {
  // clicking a button shouldn't steal focus (keeps the note input and shortcuts working)
  document.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) e.preventDefault();
  });
  document.addEventListener("keydown", onKeydown);

  // close the metrics popover on any click outside it
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".more")) toggleMetrics(false);
  });
  $("#metrics-toggle").addEventListener("click", () => toggleMetrics());

  $("#intake-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#intake-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    intake("/intake", { text }, text);
  });
  $("#intake-input").addEventListener("input", () => showIntakeError(""));
  $("#next-sample").addEventListener("click", () => intake("/intake/next", {}));

  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  }

  $(".queue-scroll").addEventListener("click", (e) => {
    const row = e.target.closest(".row:not(.removing)");
    if (row) select(row.dataset.id ? Number(row.dataset.id) : row.dataset.key);
  });

  $("#detail").addEventListener("click", (e) => {
    const button = e.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    if (action === "correct") reviewCorrect();
    if (action === "wrong") setWrongMode(!state.wrongMode);
    if (action === "pick") pickLabel(button.dataset.label);
    if (action === "submit") submitWrong();
  });
  $("#detail").addEventListener("input", () => showReviewError(""));
}

function init() {
  for (const el of document.querySelectorAll("[data-icon]")) {
    el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon));
  }
  renderTableHead();
  bindEvents();
  renderDetail();
  refresh();
  setInterval(() => {
    if (!document.hidden) refresh();
  }, POLL_MS);
}

init();

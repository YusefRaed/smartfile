// PDF Editor: organize pages across several PDFs, edit text, draw / highlight / underline / strike out,
// delete pictures, compare before and after, and add a watermark. Everything runs in the browser.
// Work is auto-saved in this browser (IndexedDB) until you download or close the file.
import { h, $, fmtBytes, saveBlob, debounce, AppError } from "../util.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { recordJob } from "../jobs.js";
import { alertBox } from "../ui.js";
import { isLockedMode, modeFeature, stepCost, createBudget, isUnlimited } from "../editBudget.js";
import { validateFile, openPdf, pdfjs } from "../processing.js";
import { takeHandoff } from "../handoff.js";
import { createLanePages, totalPages, flatPages, movePageAcross, rotateLanePage, duplicateLanePage, removeLanePage, removeLane, lanesChanged, rebuildLanes, luminance, nextKey } from "../pageOps.js";
import { dropCoveredText } from "../pdfLogic.js";
import { readEditMarks, groupTextLines, exportMerged, applyEdits, applyWatermark, classifyFont, fitFactor, snapToText, imageBoxes, makeSignature, signatureInk, FONT_CSS } from "../pdfTools.js";

const user = await initPage({ access: "user" });
const { limits } = await me(user);
// Free users: Edit text is limited to 30 characters, and some tools are VIP only (rules in js/config.js, saved per account on the server).
const budget = createBudget(user.role);
await budget.load();
const vip = isUnlimited(user.role);
const MAX_PAGES = 300;
const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs = {}) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const stemOf = (name) => String(name || "document").replace(/\.[^.]+$/, "").slice(0, 80) || "document";
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// ----- state -----
// docs: every PDF that was opened or added. lanes: one row per PDF in the organizer, holding its pages (pages can be dragged between rows).
// pdf / bytes: the first (after merging: the only) document, which the Edit tab works on.
let docs = new Map(), lanes = [], docSeq = 0, laneSeq = 0, pdf = null, bytes = null, file = null;
let thumbs = new Map(), thumbQueue = Promise.resolve();
let tab = "organize", editPage = 0, edits = {}, mode = "text", renderSeq = 0, compare = false;
let changedAny = false, usedEdit = false, mergedAny = false, busy = false, dirty = false, pendingSession = null;
const wm = { text: "", size: 48, opacity: 0.2, color: "#888888", angle: 45 };
const toolColors = { draw: "#111827", highlight: "#ffe14d", underline: "#dc2626", strike: "#dc2626" };
let penWidthValue = 2;
const MARKS = ["highlight", "underline", "strike"], DRAW_MODES = ["draw", ...MARKS];

// Links from the home page can open a specific tab or tool, e.g. editor.html?tab=watermark or ?tab=edit&tool=draw.
const params = new URLSearchParams(location.search);
const START = { tab: ["organize", "edit", "watermark"].includes(params.get("tab")) ? params.get("tab") : "organize", hint: params.get("hint") };
if (["text", "add", "draw", "highlight", "underline", "strike", "image", "erase"].includes(params.get("tool"))) mode = params.get("tool");
let startLocked = null;
if (isLockedMode(user.role, mode)) { startLocked = mode; mode = "text"; }

const messages = h("div");
const say = (kind, text) => messages.replaceChildren(alertBox(kind, text));
const root = h("div", { class: "card wide editor-card" });

function upgradeNote(text) {
  messages.replaceChildren(h("div", { class: "alert info upgrade-note" }, h("span", null, text), h("a", { class: "btn", href: "vip.html" }, "See VIP")));
  messages.scrollIntoView?.({ block: "nearest" });
}
const lockedText = (key) => `${modeFeature[key]} is a VIP tool. Free accounts can organize pages, merge, add a watermark, add text and edit up to ${budget.limit} characters of text.`;
const budgetEl = h("div", { class: "budget-note" });
function updateBudget() {
  if (vip) return;
  budgetEl.classList.toggle("empty", budget.left <= 0);
  budgetEl.replaceChildren(...(budget.left > 0 ? [`Edit text: ${budget.left} of ${budget.limit} characters left`] : ["Edit text allowance used up. ", h("a", { href: "vip.html" }, "Get VIP for unlimited")]));
  stage.querySelectorAll(".overlay input.tl:not(.added)").forEach((el) => { el.readOnly = !budget.canSpend(1); });
}
budget.onChange(() => updateBudget());
const syncMain = () => { const first = docs.values().next().value; pdf = first?.pdf ?? null; bytes = first?.bytes ?? null; };
const newLane = (d) => ({ id: ++laneSeq, name: stemOf(d.name), pages: createLanePages(d.pdf.numPages, d.id) });
const laneMeta = () => lanes.filter((l) => l.pages.length).map((l) => ({ id: l.id, name: l.name, count: l.pages.length }));
function prune() {
  const used = new Set(flatPages(lanes).map((p) => p.doc));
  for (const id of [...docs.keys()]) if (!used.has(id)) docs.delete(id);
  syncMain();
}

// ----- auto-save (browser only; cleared on Download or Close) -----
const STORE = "session", sessionKey = `u${user?.id ?? user?.email ?? "me"}`;
function idbStore(access, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("smartfile-editor", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction(STORE, access);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req?.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
async function saveSession() {
  if (!dirty || !docs.size || !file) return;
  try {
    await idbStore("readwrite", (s) => s.put({ v: 1, ts: Date.now(), name: file.name, docs: [...docs.values()].map((d) => ({ id: d.id, name: d.name, bytes: d.bytes })),
      lanes, edits, tab, editPage, usedEdit, changedAny, mergedAny, wm: { ...wm }, laneSeq, docSeq }, sessionKey));
  } catch { /* storage full or blocked: auto-save is best effort */ }
}
const scheduleSave = debounce(saveSession, 700);
const markDirty = () => { dirty = true; scheduleSave(); };

// ----- undo / redo for edits (text, drawings, highlights, erased areas) -----
// Each snapshot copies the structure but shares the big picture strings, so history stays light.
const HIST_MAX = 60;
const cloneEdits = (v) => (Array.isArray(v) ? v.map(cloneEdits) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cloneEdits(x)])) : v);
let hist = { past: [], future: [], cur: "{}", curObj: {}, t: 0 };
const undoBtn = h("button", { type: "button", class: "sec", id: "undo", title: "Undo (Ctrl+Z)", "aria-label": "Undo", onclick: () => undo() }, "\u21b6 Undo");
const redoBtn = h("button", { type: "button", class: "sec", id: "redo", title: "Redo (Ctrl+Y)", "aria-label": "Redo", onclick: () => redo() }, "Redo \u21b7");
function refreshUndo() { undoBtn.disabled = !hist.past.length; redoBtn.disabled = !hist.future.length; }
function resetHistory() { hist = { past: [], future: [], cur: JSON.stringify(edits), curObj: cloneEdits(edits), t: 0 }; refreshUndo(); }
function recordHistory() {
  const now = JSON.stringify(edits);
  if (now === hist.cur) return;
  const t = Date.now();
  // Typing and dragging make many tiny changes: they count as one step.
  const burst = t - hist.t < (document.activeElement?.matches?.("input.tl") ? 900 : 400);
  if (!(burst && hist.past.length)) { hist.past.push(hist.curObj); if (hist.past.length > HIST_MAX) hist.past.shift(); }
  hist.cur = now; hist.curObj = cloneEdits(edits); hist.future = []; hist.t = t;
  refreshUndo();
}
function stepHistory(from, to) {
  if (!from.length) return;
  const before = hist.curObj, prev = from.pop();
  to.push(before);
  edits = cloneEdits(prev); hist.curObj = prev; hist.cur = JSON.stringify(edits); hist.t = 0;
  // Jump to the page that changed so the person sees what happened.
  const changed = [...new Set([...Object.keys(before), ...Object.keys(edits)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(edits[k])).map(Number);
  if (changed.length && !changed.includes(editPage)) editPage = Math.max(0, Math.min(pdf.numPages - 1, changed[0]));
  pageInput.value = editPage + 1;
  setTarget(null); renderEditPage(); updatePending(false); markDirty(); refreshUndo();
}
const undo = () => stepHistory(hist.past, hist.future);
const redo = () => stepHistory(hist.future, hist.past);
document.addEventListener("keydown", (e) => {
  if (tab !== "edit" || !pdf || busy || !(e.ctrlKey || e.metaKey) || e.altKey || e.target?.closest?.(".find-box")) return;
  const k = e.key.toLowerCase();
  if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
});
const clearSession = async () => { dirty = false; pendingSession = null; try { await idbStore("readwrite", (s) => s.delete(sessionKey)); } catch { /* ignore */ } };
const readSession = async () => { try { const s = await idbStore("readonly", (st) => st.get(sessionKey)); return s?.v === 1 && s.docs?.length ? s : null; } catch { return null; } };

async function restoreSession() {
  const s = pendingSession;
  if (!s) return;
  say("info", "Restoring your work...");
  try {
    const loaded = new Map();
    for (const d of s.docs) loaded.set(d.id, { id: d.id, name: d.name, bytes: d.bytes, pdf: await openPdf(new File([d.bytes], d.name, { type: "application/pdf" })) });
    docs = loaded; syncMain();
    file = new File([s.docs[0].bytes], s.name, { type: "application/pdf" });
    lanes = s.lanes; edits = s.edits || {}; resetHistory(); tab = s.tab || "organize"; editPage = Math.min(s.editPage || 0, pdf.numPages - 1);
    usedEdit = !!s.usedEdit; changedAny = !!s.changedAny; mergedAny = !!s.mergedAny; Object.assign(wm, s.wm || {});
    docSeq = Math.max(docSeq, s.docSeq || 0, ...loaded.keys()); laneSeq = Math.max(laneSeq, s.laneSeq || 0, ...lanes.map((l) => l.id));
    thumbs = new Map(); thumbQueue = Promise.resolve(); pendingSession = null; dirty = true;
    messages.replaceChildren();
    renderShell();
    say("success", "Your unsaved work was restored.");
  } catch {
    await clearSession();
    say("error", "The saved work could not be restored.");
    renderShell();
  }
}

// ----- loading -----
const picker = h("input", { id: "pdf-file", type: "file", accept: ".pdf,application/pdf", class: "visually-hidden" });
const addPicker = h("input", { id: "add-pdf", type: "file", accept: ".pdf,application/pdf", multiple: true, class: "visually-hidden" });
const dropTitle = h("strong", null, "Drop a PDF here");
const dropzone = h("label", { class: "dropzone", for: "pdf-file" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), dropTitle, h("span", { class: "muted small" }, `or click to browse - up to ${limits.max_mb} MB`));
picker.addEventListener("change", () => picker.files[0] && loadFile(picker.files[0]));
addPicker.addEventListener("change", () => { const list = [...addPicker.files]; addPicker.value = ""; if (list.length) addFiles(list); });
["dragenter", "dragover"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove("over"); }));
dropzone.addEventListener("drop", (e) => e.dataTransfer?.files?.[0] && loadFile(e.dataTransfer.files[0]));

async function readDoc(f, already = 0) {
  if (!/\.pdf$/i.test(f.name)) throw new AppError("Choose a PDF file (.pdf).");
  await validateFile(f, "pdf", limits.max_mb * 1048576);
  const doc = await openPdf(f);
  if (already + doc.numPages > MAX_PAGES) throw new AppError(`That would make ${already + doc.numPages} pages. The editor supports up to ${MAX_PAGES}.`);
  return { id: ++docSeq, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), pdf: doc };
}

async function loadFile(f) {
  say("info", "Opening PDF...");
  try {
    const d = await readDoc(f);
    await clearSession();
    file = f; docs = new Map([[d.id, d]]); syncMain(); lanes = [newLane(d)];
    thumbs = new Map(); thumbQueue = Promise.resolve(); edits = {}; resetHistory(); editPage = 0; tab = START.tab; START.tab = "organize"; compare = false;
    changedAny = false; usedEdit = false; mergedAny = false;
    messages.replaceChildren();
    renderShell();
  } catch (e) {
    say("error", e.message || "This PDF could not be opened.");
    picker.value = "";
  }
}

// ----- shared helpers -----
function setBusy(on, label = "") {
  busy = on;
  root.querySelectorAll("button, input").forEach((el) => { if (el !== picker && el !== addPicker) el.disabled = on || el.dataset.off === "1"; });
  if (on) say("info", label || "Working..."); else { refreshUndo(); syncSigButtons(); }
}
const guard = (fn) => async (...a) => {
  if (busy) return;
  try { await fn(...a); } catch (e) { say("error", e.message || "Something went wrong."); } finally { if (busy) setBusy(false); }
};

const addFiles = guard(async (list) => {
  setBusy(true, "Adding PDF...");
  const names = [];
  for (const f of list) {
    const d = await readDoc(f, totalPages(lanes));
    docs.set(d.id, d); lanes = [...lanes, newLane(d)]; names.push(f.name); mergedAny = true;
  }
  syncMain(); markDirty();
  messages.replaceChildren();
  renderShell();
  say("success", `Added ${names.join(", ")}. Drag pages between the PDFs, then download one merged file.`);
});

// Rebuilds the working document from a finished blob. The lanes are kept (as page ranges of the new file).
async function replaceDoc(blob, usedEditing) {
  const nb = new Uint8Array(await blob.arrayBuffer());
  const p = await openPdf(new File([blob], file.name, { type: "application/pdf" }));
  const d = { id: ++docSeq, name: file.name, bytes: nb, pdf: p };
  const meta = laneMeta();
  docs = new Map([[d.id, d]]); syncMain();
  lanes = rebuildLanes(meta, d.id);
  thumbs = new Map(); thumbQueue = Promise.resolve(); edits = {}; resetHistory();
  editPage = Math.min(editPage, p.numPages - 1);
  changedAny = true; usedEdit = usedEdit || usedEditing;
  markDirty();
}
async function commitOrganize() {
  if (!lanesChanged(lanes, docs.size, pdf?.numPages ?? 0)) return;
  setBusy(true, "Applying page changes...");
  const sources = new Map([...docs].map(([id, d]) => [id, d.bytes]));
  await replaceDoc(await exportMerged(sources, flatPages(lanes)), false);
}
async function commitEdits() {
  const ops = buildOps();
  if (!Object.keys(ops).length) return;
  setBusy(true, "Applying your edits...");
  await replaceDoc(await applyEdits(bytes, ops, { flatten: flattenBox.checked, progress: ({ label }) => label && say("info", label) }), true);
}
const commit = () => (tab === "edit" ? commitEdits() : commitOrganize());

const switchTab = guard(async (t) => {
  if (t === tab) return;
  if (tab === "edit" || t === "edit") await commit();
  messages.replaceChildren();
  tab = t;
  renderShell();
});

const download = guard(async () => {
  await commit();
  const hasWm = wm.text.trim().length > 0;
  if (!changedAny && !hasWm) return say("info", "No changes yet. Make an edit, change the page order, add a PDF or a watermark first.");
  setBusy(true, "Preparing your PDF...");
  let blob = new Blob([bytes], { type: "application/pdf" });
  if (hasWm) blob = await applyWatermark(bytes, { ...wm, size: Number(wm.size) || 48, opacity: Number(wm.opacity) || 0.2, color: hexToRgb(wm.color) });
  const edited = usedEdit || hasWm;
  const op = edited ? "edit_pdf" : "organize_pdf";
  saveBlob(blob, `${stemOf(file.name)}-${mergedAny ? "merged" : edited ? "edited" : "organized"}.pdf`);
  await clearSession();
  try {
    await recordJob(user, file, op, blob);
    say("success", `Downloaded (${fmtBytes(blob.size)}) and saved to your history. Your auto-saved copy was cleared.`);
  } catch (e) {
    say("info", `Downloaded (${fmtBytes(blob.size)}). It could not be saved to history: ${e.message}`);
  }
  renderShell();
});

const closeFile = async () => {
  if (!confirm("Close this PDF? Unsaved changes will be lost.")) return;
  docs = new Map(); lanes = []; pdf = bytes = file = null; edits = {}; resetHistory(); compare = false; messages.replaceChildren(); picker.value = "";
  await clearSession();
  renderShell();
};

// ----- shell -----
const flattenBox = h("input", { type: "checkbox", id: "flatten" });

function renderShell() {
  if (!docs.size) {
    root.replaceChildren(h("h2", null, "PDF Editor"),
      h("p", { class: "muted" }, "Open a PDF to reorder, rotate, duplicate or delete pages, merge other PDFs, edit text, draw, highlight, delete pictures and add a watermark. Your file stays in your browser."),
      messages, pendingSession ? restoreBanner() : null, dropzone, picker);
    return;
  }
  const tabBtn = (key, label) => h("button", { type: "button", class: tab === key ? "on" : "", onclick: () => switchTab(key) }, label);
  const n = totalPages(lanes);
  const size = [...docs.values()].reduce((sum, d) => sum + d.bytes.length, 0);
  root.replaceChildren(
    h("div", { class: "editor-head" },
      h("div", null, h("h2", null, "PDF Editor"), h("p", { class: "muted small" }, `${file.name}${lanes.length > 1 ? ` + ${lanes.length - 1} more PDF${lanes.length === 2 ? "" : "s"}` : ""} - ${n} page${n === 1 ? "" : "s"} - ${fmtBytes(size)}`)),
      h("div", { class: "editor-actions" },
        h("button", { type: "button", class: "sec", onclick: closeFile }, "Close"),
        h("button", { type: "button", id: "download", onclick: download }, "Download PDF"))),
    h("div", { class: "tabs" }, tabBtn("organize", "Organize pages"), tabBtn("edit", "Edit & draw"), tabBtn("watermark", "Watermark")),
    messages,
    tab === "organize" ? organizerView() : tab === "edit" ? editView() : watermarkView());
  if (tab === "edit") { renderEditPage(); if (startLocked) { upgradeNote(lockedText(startLocked)); startLocked = null; } }
}

function restoreBanner() {
  const s = pendingSession;
  return h("div", { class: "restore-note" },
    h("span", null, `Unsaved work found: ${s.name}${s.docs.length > 1 ? ` + ${s.docs.length - 1} more` : ""}, saved ${new Date(s.ts).toLocaleString()}.`),
    h("button", { type: "button", onclick: restoreSession }, "Restore"),
    h("button", { type: "button", class: "sec", onclick: async () => { await clearSession(); renderShell(); } }, "Discard"));
}

// ----- organizer (one row per PDF, pages can be dragged between rows) -----
function getThumb(docId, src) {
  const k = `${docId}:${src}`;
  if (!thumbs.has(k)) {
    thumbs.set(k, (thumbQueue = thumbQueue.then(async () => {
      const d = docs.get(docId);
      if (!d) return "";
      const page = await d.pdf.getPage(src + 1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 220 / Math.max(base.width, base.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
      return canvas.toDataURL("image/jpeg", 0.75);
    }).catch(() => "")));
  }
  return thumbs.get(k);
}

let dragFrom = null; // { lane, index } of the page being dragged
function organizerView() {
  const wrap = h("div", { class: "lanes" });
  const note = h("p", { class: "muted small" });
  const status = () => {
    const n = totalPages(lanes);
    note.textContent = lanesChanged(lanes, docs.size, pdf?.numPages ?? 0)
      ? `${n} page${n === 1 ? "" : "s"} in the new document. Changes apply when you download or switch tabs.`
      : "Drag pages to reorder them, or use the buttons on each page. Use the Merge box below to combine more PDFs.";
  };
  const redraw = () => { prune(); wrap.replaceChildren(...lanes.map(laneEl)); status(); markDirty(); };
  const set = (next) => { lanes = next; redraw(); };

  const cardEl = (p, li, i) => {
    const img = h("img", { alt: `Page ${p.src + 1}`, draggable: "false", style: `transform:rotate(${p.rotation}deg)` });
    getThumb(p.doc, p.src).then((url) => { if (url) img.src = url; });
    const act = (label, glyph, fn, disabled) => h("button", { type: "button", class: "sec icon", title: label, "aria-label": label, disabled, onclick: () => set(fn()) }, glyph);
    const at = (idx) => movePageAcross(lanes, { lane: li, index: i }, { lane: li, index: idx });
    return h("div", { class: "page-card", draggable: "true", title: `${docs.get(p.doc)?.name || "PDF"} - page ${p.src + 1}`,
      ondragstart: (e) => { dragFrom = { lane: li, index: i }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", `${li}:${i}`); },
      ondragend: () => { dragFrom = null; },
      ondragover: (e) => { if (!dragFrom) return; e.preventDefault(); e.currentTarget.classList.add("drop"); },
      ondragleave: (e) => e.currentTarget.classList.remove("drop"),
      ondrop: (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove("drop"); if (dragFrom) { const from = dragFrom; dragFrom = null; set(movePageAcross(lanes, from, { lane: li, index: i })); } } },
      h("div", { class: "thumb" }, img),
      h("div", { class: "page-no" }, `Position ${i + 1}`, p.src !== i || p.rotation ? h("span", { class: "muted small" }, ` (page ${p.src + 1}${p.rotation ? `, ${p.rotation}\u00b0` : ""})`) : null),
      h("div", { class: "page-tools" },
        act("Move earlier", "\u25c0", () => at(i - 1), i === 0),
        act("Move later", "\u25b6", () => at(i + 1), i === lanes[li].pages.length - 1),
        act("Rotate left", "\u21ba", () => rotateLanePage(lanes, li, i, -90)),
        act("Rotate right", "\u21bb", () => rotateLanePage(lanes, li, i, 90)),
        act("Duplicate page", "\u29c9", () => duplicateLanePage(lanes, li, i)),
        act("Delete page", "\u2715", () => removeLanePage(lanes, li, i), totalPages(lanes) <= 1)));
  };

  const laneEl = (lane, li) => {
    const grid = h("div", { class: "page-grid" }, lane.pages.length ? lane.pages.map((p, i) => cardEl(p, li, i)) : h("p", { class: "muted small lane-empty" }, "Empty. Drop pages here, or remove this PDF."));
    grid.addEventListener("dragover", (e) => { if (dragFrom) e.preventDefault(); });
    grid.addEventListener("drop", (e) => { if (!dragFrom) return; e.preventDefault(); const from = dragFrom; dragFrom = null; set(movePageAcross(lanes, from, { lane: li, index: lane.pages.length })); });
    const removable = lanes.length > 1 && totalPages(lanes) > lane.pages.length;
    return h("section", { class: "lane" },
      h("div", { class: "lane-head" },
        h("strong", null, lane.name), h("span", { class: "muted small" }, `${lane.pages.length} page${lane.pages.length === 1 ? "" : "s"}`),
        lanes.length > 1 ? h("button", { type: "button", class: "sec", disabled: !removable, onclick: () => { if (confirm(`Remove "${lane.name}" and its pages from the result?`)) set(removeLane(lanes, li)); } }, "Remove this PDF") : null),
      grid);
  };

  redraw();
  return h("div", null,
    h("div", { class: "organize-bar" }, note),
    h("div", { class: "merge-box" },
      h("span", { class: "merge-icon", "aria-hidden": "true" }, "\u29c9"),
      h("div", { class: "merge-copy" }, h("strong", null, "Merge PDFs"), h("span", null, "Add one or more PDFs and combine them into a single file.")),
      h("button", { type: "button", id: "add-pdf-btn", class: "merge-btn", onclick: () => addPicker.click() }, "+ Merge a PDF"), addPicker),
    wrap);
}

// ----- watermark -----
function watermarkView() {
  const text = h("input", { type: "text", id: "wm-text", maxlength: "60", placeholder: "e.g. CONFIDENTIAL", value: wm.text, "aria-label": "Watermark text" });
  const size = h("input", { type: "number", id: "wm-size", min: "12", max: "200", step: "1", value: wm.size, "aria-label": "Watermark size" });
  const opacity = h("input", { type: "range", id: "wm-opacity", min: "0.05", max: "0.8", step: "0.05", value: wm.opacity, "aria-label": "Watermark opacity" });
  const color = h("input", { type: "color", id: "wm-color", value: wm.color, "aria-label": "Watermark color" });
  const angle = h("select", { id: "wm-angle", "aria-label": "Watermark direction" }, [[45, "Diagonal"], [0, "Horizontal"], [90, "Vertical"]].map(([v, t]) => h("option", { value: v }, t)));
  angle.value = String(wm.angle);
  const sample = h("span", null);
  const preview = h("div", { class: "wm-preview", "aria-label": "Watermark preview" }, sample);
  const paint = () => {
    sample.textContent = wm.text.trim() || "Your watermark";
    Object.assign(sample.style, { fontSize: `${Math.max(10, Math.min(72, Number(wm.size) || 48) * 0.7)}px`, opacity: wm.text.trim() ? wm.opacity : 0.25, color: wm.color, transform: `rotate(${-wm.angle}deg)` });
  };
  const sync = () => { wm.text = text.value; wm.size = Math.max(12, Math.min(200, Number(size.value) || 48)); wm.opacity = Number(opacity.value); wm.color = color.value; wm.angle = Number(angle.value); paint(); markDirty(); };
  [text, size, opacity, color, angle].forEach((el) => el.addEventListener("input", sync));
  paint();
  return h("div", null,
    h("p", { class: "muted small" }, "A text watermark is added to every page when you download. Leave the text empty for no watermark."),
    h("div", { class: "edit-toolbar wm-bar" },
      h("label", { for: "wm-text" }, "Text"), text, h("label", { for: "wm-size" }, "Size"), size,
      h("label", { for: "wm-opacity" }, "Opacity"), opacity, h("label", { for: "wm-color" }, "Color"), color,
      h("label", { for: "wm-angle" }, "Direction"), angle,
      h("button", { type: "button", class: "sec", onclick: () => { text.value = ""; sync(); } }, "Remove watermark")),
    preview);
}

// ----- editor: text, drawing, pictures -----
const modeBtn = (key, label) => {
  const locked = isLockedMode(user.role, key);
  return h("button", { type: "button", class: `${mode === key ? "on" : "sec"} mode-btn${locked ? " locked" : ""}`, "data-mode": key, title: locked ? "VIP tool" : "",
    onclick: () => { if (locked) return upgradeNote(lockedText(key)); mode = key; renderShell(); } }, label, locked ? h("span", { class: "vip-badge" }, "VIP") : null);
};
const sizeInput = h("input", { type: "number", id: "tsize", min: 4, max: 200, step: 0.5, value: 14, "aria-label": "Font size" });
const colorInput = h("input", { type: "color", id: "tcolor", value: "#000000", "aria-label": "Text color" });
const famSel = h("select", { id: "tfam", "aria-label": "Font style" }, h("option", { value: "sans" }, "Sans (Arial)"), h("option", { value: "serif" }, "Serif (Times)"), h("option", { value: "mono" }, "Mono (Courier)"));
const boldBtn = h("button", { type: "button", class: "sec fmt-b", id: "tbold", title: "Bold", "aria-pressed": "false" }, "B");
const italicBtn = h("button", { type: "button", class: "sec fmt-i", id: "titalic", title: "Italic", "aria-pressed": "false" }, "I");
const fmtLabel = h("span", { class: "muted small" });
const findInput = h("input", { type: "text", id: "tfind", placeholder: "Find", "aria-label": "Find text" });
const replInput = h("input", { type: "text", id: "trepl", placeholder: "Replace with", "aria-label": "Replace with" });
const zoomSel = h("select", { id: "tzoom", "aria-label": "Zoom" }, [[0.75, "75%"], [1, "100%"], [1.25, "125%"], [1.5, "150%"], [2, "200%"]].map(([v, t]) => h("option", { value: v }, t)));
zoomSel.value = "1";
const penColor = h("input", { type: "color", id: "pencolor", value: "#111827", "aria-label": "Pen color" });
const penWidth = h("input", { type: "number", id: "penwidth", min: 0.5, max: 30, step: 0.5, value: 2, "aria-label": "Pen width" });
penColor.addEventListener("input", () => { if (DRAW_MODES.includes(mode)) toolColors[mode] = penColor.value; });
penWidth.addEventListener("input", () => { const v = Number(penWidth.value); if (v >= 0.5 && v <= 30) penWidthValue = v; });

// Formatting bar: edits the focused text (or the defaults used for new text when nothing is focused).
const defaults = { fam: "sans", b: false, i: false, size: 14, color: [0, 0, 0], k: 1 };
let target = null; // { fmt, update(patch), label }
const hex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
function syncBar() {
  const f = target ? target.fmt : defaults;
  famSel.value = f.fam; sizeInput.value = String(Math.round(f.size * 10) / 10); colorInput.value = hex(f.color);
  boldBtn.classList.toggle("on", !!f.b); boldBtn.setAttribute("aria-pressed", String(!!f.b));
  italicBtn.classList.toggle("on", !!f.i); italicBtn.setAttribute("aria-pressed", String(!!f.i));
  fmtLabel.textContent = target ? `Formatting: ${target.label}` : "Formatting: defaults for new text";
}
function setTarget(t) { target = t; syncBar(); }
function changeFmt(patch) { if (target) target.update(patch); else Object.assign(defaults, patch); syncBar(); }
famSel.onchange = () => changeFmt({ fam: famSel.value });
boldBtn.onclick = () => changeFmt({ b: !(target ? target.fmt : defaults).b });
italicBtn.onclick = () => changeFmt({ i: !(target ? target.fmt : defaults).i });
sizeInput.oninput = () => { const v = Number(sizeInput.value); if (v >= 4 && v <= 200) changeFmt({ size: v }); };
colorInput.oninput = () => changeFmt({ color: hexToRgb(colorInput.value) });

const measure = document.createElement("canvas").getContext("2d");
const cssFont = (f, px) => `${f.i ? "italic " : ""}${f.b ? "700 " : "400 "}${px}px ${FONT_CSS[f.fam]}`;
const textW = (f, px, text) => { measure.font = cssFont(f, px); return measure.measureText(text).width; };
// Most common dark/bright ink colour inside a box: the pixels that differ most from the background.
function detectColor(canvas, out, l, t, w, hgt, bg) {
  try {
    const x = Math.max(0, Math.floor(l * out)), y = Math.max(0, Math.floor(t * out));
    const cw = Math.min(canvas.width - x, Math.ceil(w * out)), ch = Math.min(canvas.height - y, Math.ceil(hgt * out));
    if (cw < 2 || ch < 2) return null;
    const d = canvas.getContext("2d").getImageData(x, y, cw, ch).data;
    const dist = new Float32Array(cw * ch);
    let max = 0;
    for (let i = 0, p = 0; i < dist.length; i++, p += 4) { const v = Math.abs(d[p] - bg[0]) + Math.abs(d[p + 1] - bg[1]) + Math.abs(d[p + 2] - bg[2]); dist[i] = v; if (v > max) max = v; }
    if (max < 90) return null;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0, p = 0; i < dist.length; i++, p += 4) if (dist[i] >= max * 0.85) { r += d[p]; g += d[p + 1]; b += d[p + 2]; n++; }
    return n ? [r / n, g / n, b / n].map(Math.round) : null;
  } catch { return null; }
}
const pageInput = h("input", { type: "number", id: "pageno", min: 1, "aria-label": "Page number" });
const stage = h("div", { class: "edit-stage" });
const pendingNote = h("span", { class: "muted small" });

function stateFor(create) {
  if (!edits[editPage] && create) edits[editPage] = { lines: {}, added: [], covers: [], ink: [], marks: [], sigs: [] };
  const s = edits[editPage];
  if (s) { s.ink ||= []; s.marks ||= []; s.sigs ||= []; }
  return s;
}
function buildOps() {
  const out = {};
  for (const [pi, st] of Object.entries(edits)) {
    const ops = [];
    for (const l of Object.values(st.lines)) {
      // cy/ch = the cover's real vertical extent (set when the line was edited); older saved sessions used the taller box.
      // Lines saved by an older version (no g:2) have a short patch that leaves descender tips behind: re-cover them with the full height and a flat colour.
      const cur = l.g === 2 && l.cy != null;
      ops.push({ type: "cover", x: l.x - 1.5, y: cur ? l.cy : l.y - l.osize * 0.42, w: l.width + 3, h: cur ? l.ch : l.osize * 1.22, color: l.bg, png: cur ? l.patch : null });
      if (l.text.trim()) ops.push({ type: "text", x: l.x, y: l.y, size: l.fmt.size, text: l.text, color: l.fmt.color, fam: l.fmt.fam, b: l.fmt.b, i: l.fmt.i, k: l.fmt.k });
    }
    for (const c of st.covers) ops.push({ type: "cover", x: c.x, y: c.y, w: c.w, h: c.h, color: c.color, png: c.png });
    for (const a of st.added) if (a.text.trim()) ops.push({ type: "text", x: a.x, y: a.y, size: a.fmt.size, text: a.text, color: a.fmt.color, fam: a.fmt.fam, b: a.fmt.b, i: a.fmt.i, k: 1 });
    for (const s of st.ink || []) ops.push({ type: "ink", pts: s.pts, color: s.color, width: s.width });
    for (const m of st.marks || []) ops.push({ type: "mark", kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, color: m.color });
    for (const g of st.sigs || []) ops.push(...signatureInk(g.sig, g));
    if (ops.length) out[pi] = ops;
  }
  return out;
}
const countPending = () => Object.values(buildOps()).reduce((n, o) => n + o.length, 0);
function updatePending(user = true) {
  const n = countPending();
  pendingNote.textContent = n ? `${n} edit${n === 1 ? "" : "s"} pending` : "No edits yet";
  if (user) { recordHistory(); markDirty(); }
}

const MODES = [["text", "Edit text"], ["add", "Add text"], ["draw", "Draw"], ["highlight", "Highlight"], ["underline", "Underline"], ["strike", "Strike out"], ["image", "Delete picture"], ["erase", "Erase area"]];
const HINTS = {
  text: "Click a line to edit it. SmartFile detects its font, size and color; adjust them in the bar if needed. Clear a line to delete it.",
  add: "Click anywhere on the page to place a new text box, then type. Drag the \u2725 handle to move it.",
  draw: "Draw with the mouse or your finger. Press \"Save as my signature\" to keep what you just drew on this device, then \"Use my signature\" places it on any page (drag to move, corner to resize).",
  highlight: "Drag across text to highlight it.",
  underline: "Drag along text to underline it.",
  strike: "Drag along text to strike it out.",
  image: "Click a picture to delete it. Tick \"Permanently remove\" below for confidential pictures, otherwise the original image data stays hidden inside the file.",
  erase: "Drag a rectangle over text or an image to erase it.",
};

// ----- saved signature (kept only in this browser, per user) -----
const SIG_KEY = `sig-${sessionKey}`;
let savedSig = null, pageCtx = null;
const saveSigBtn = h("button", { type: "button", class: "sec", id: "sig-save", title: "Keep the strokes you just drew as your signature", onclick: () => saveMySignature() }, "Save as my signature");
const useSigBtn = h("button", { type: "button", class: "sec", id: "sig-use", title: "Place your saved signature on this page", onclick: () => useMySignature() }, "Use my signature");
const delSigBtn = h("button", { type: "button", class: "sec", id: "sig-del", title: "Remove the saved signature from this device", onclick: () => deleteMySignature() }, "Delete saved signature");
function syncSigButtons() { useSigBtn.disabled = !savedSig; delSigBtn.disabled = !savedSig; }
async function loadSig() {
  try { const r = await idbStore("readonly", (st) => st.get(SIG_KEY)); savedSig = r?.sig?.strokes?.length ? r.sig : null; } catch { savedSig = null; }
  syncSigButtons();
}
async function saveMySignature() {
  const st = stateFor(false);
  const ink = (st?.ink || []).slice().sort((a, b) => a.seq - b.seq);
  if (!ink.length) return say("info", "Draw your signature first, then press \"Save as my signature\".");
  // "Just drawn" = the last run of strokes, each started within 8 seconds of the one before.
  const run = [ink[ink.length - 1]];
  for (let i = ink.length - 2; i >= 0; i--) { if (ink[i].t && run[0].t && run[0].t - ink[i].t <= 8000) run.unshift(ink[i]); else break; }
  const sig = makeSignature(run);
  if (!sig) return;
  try {
    await idbStore("readwrite", (store) => store.put({ v: 1, sig }, SIG_KEY));
    savedSig = sig; syncSigButtons();
    say("success", `Signature saved on this device (${run.length} stroke${run.length === 1 ? "" : "s"}). Press "Use my signature" to place it on any page.`);
  } catch { say("error", "The signature could not be saved in this browser (storage may be blocked)."); }
}
async function deleteMySignature() {
  try { await idbStore("readwrite", (store) => store.delete(SIG_KEY)); } catch { /* ignore */ }
  savedSig = null; syncSigButtons();
  say("success", "Saved signature deleted from this device.");
}
function useMySignature() {
  if (!savedSig) return say("info", "You have no saved signature yet. Draw one, then press \"Save as my signature\".");
  if (!pageCtx) return say("info", "Open a page you can edit first (rotated pages cannot be edited).");
  pageCtx.placeSig(savedSig);
}

function removeLastDrawing() {
  const st = stateFor(false);
  if (!st) return;
  const last = [...(st.ink || []).map((v) => ({ v, list: st.ink })), ...(st.marks || []).map((v) => ({ v, list: st.marks })), ...(st.sigs || []).map((v) => ({ v, list: st.sigs }))].sort((a, b) => b.v.seq - a.v.seq)[0];
  if (!last) return;
  last.list.splice(last.list.indexOf(last.v), 1);
  updatePending();
  renderEditPage();
}

function editView() {
  pageInput.max = pdf.numPages; pageInput.value = editPage + 1;
  pageInput.onchange = () => goTo((Number(pageInput.value) || 1) - 1);
  zoomSel.onchange = () => renderEditPage();
  setTarget(null);
  updatePending(false);
  penColor.value = toolColors[mode] || "#111827";
  penWidth.value = String(penWidthValue);
  const textMode = mode === "text" || mode === "add";
  updateBudget();
  const sideGroup = (title, ...kids) => h("div", { class: "side-group" }, title ? h("h4", null, title) : null, ...kids);
  return h("div", { class: "edit-layout" },
    h("aside", { class: "edit-side", "aria-label": "Editing tools" },
      sideGroup("Tools", h("div", { class: "mode-list", role: "group", "aria-label": "Tool" }, MODES.map(([k, t]) => modeBtn(k, t))), vip ? null : budgetEl),
      sideGroup("Page",
        h("div", { class: "page-nav" },
          h("button", { type: "button", class: "sec", disabled: editPage === 0, onclick: () => goTo(editPage - 1) }, "Prev"), pageInput,
          h("span", { class: "muted" }, `of ${pdf.numPages}`),
          h("button", { type: "button", class: "sec", disabled: editPage >= pdf.numPages - 1, onclick: () => goTo(editPage + 1) }, "Next")),
        h("div", { class: "page-nav" }, h("label", { for: "tzoom" }, "Zoom"), zoomSel)),
      sideGroup(null, h("div", { class: "side-actions" }, undoBtn, redoBtn, h("button", { type: "button", class: "sec", onclick: () => { delete edits[editPage]; renderEditPage(); updatePending(); } }, "Reset this page")), pendingNote),
      textMode ? sideGroup("Text", h("div", { class: "fmt-bar" }, famSel, boldBtn, italicBtn, h("label", { for: "tsize" }, "Size"), sizeInput, h("label", { for: "tcolor" }, "Color"), colorInput), fmtLabel,
        mode === "text" ? h("div", { class: "find-box" }, findInput, replInput, h("button", { type: "button", class: "sec", onclick: replaceOnPage }, vip ? "Replace on page" : "Replace on page (VIP)")) : null) : null,
      DRAW_MODES.includes(mode) ? sideGroup("Pen", h("div", { class: "fmt-bar" },
        h("label", { for: "pencolor" }, "Color"), penColor,
        mode === "draw" ? [h("label", { for: "penwidth" }, "Width"), penWidth] : null,
        h("button", { type: "button", class: "sec", onclick: removeLastDrawing }, "Remove last")),
        mode === "draw" ? h("div", { class: "sig-actions" }, saveSigBtn, useSigBtn, delSigBtn) : null) : null,
      h("p", { class: "muted small" }, HINTS[mode]),
      h("label", { class: "check", for: "flatten" }, flattenBox, " Permanently remove original content under edits (turns edited pages into images)"),
      h("button", { type: "button", class: "sec compare-open", id: "compare-btn", title: "Open a big window with the original page next to your edited page", onclick: openCompare }, "Compare")),
    h("div", { class: "edit-main" }, stage));
}

// Page jump shared by the sidebar and the compare window.
function goTo(n) { editPage = Math.max(0, Math.min(pdf.numPages - 1, n)); pageInput.value = editPage + 1; renderEditPage(); }

// Compare: a big window with the original page and the edited page side by side, scrolling together.
let cmpModal = null;
function openCompare() {
  if (cmpModal) return;
  compare = true;
  const onKey = (e) => { if (e.key === "Escape") closeCompare(); };
  const close = h("button", { type: "button", onclick: () => closeCompare() }, "Close");
  const header = h("div", { class: "cmp-head" },
    h("strong", null, "Compare: original and your edits"),
    h("div", { class: "page-nav" },
      h("button", { type: "button", class: "sec", onclick: () => goTo(editPage - 1) }, "Prev"), pageInput,
      h("span", { class: "muted" }, `of ${pdf.numPages}`),
      h("button", { type: "button", class: "sec", onclick: () => goTo(editPage + 1) }, "Next"),
      h("label", { for: "tzoom" }, "Zoom"), zoomSel), close);
  const body = h("div", { class: "cmp-body" }, stage);
  cmpModal = h("div", { class: "cmp-modal", role: "dialog", "aria-modal": "true", "aria-label": "Compare original and edited page" }, header, body);
  cmpModal._key = onKey;
  document.addEventListener("keydown", onKey);
  document.body.classList.add("modal-open");
  document.body.append(cmpModal);
  renderEditPage();
}
function closeCompare() {
  if (!cmpModal) return;
  document.removeEventListener("keydown", cmpModal._key);
  cmpModal.remove(); cmpModal = null; compare = false;
  document.body.classList.remove("modal-open");
  renderShell();
}

function sampleBg(canvas, out, x, y) {
  try {
    const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x * out)));
    const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y * out)));
    const d = canvas.getContext("2d").getImageData(px, py, 1, 1).data;
    return [d[0], d[1], d[2]];
  } catch { return [255, 255, 255]; }
}

// Rebuilds the background under a text line / erased area from the pixels just above and below it, blended top to bottom,
// so erased text leaves a natural fill. Pixels that belong to neighbouring text are ignored: for every column the sample
// closest to the dominant background colour of that band is used, which avoids dark smears and gradients.
function makePatch(canvas, out, left, top, w, hgt) {
  try {
    const cx = Math.max(0, Math.floor(left * out)), cy = Math.max(0, Math.floor(top * out));
    const cw = Math.min(canvas.width - cx, Math.ceil(w * out)), ch = Math.min(canvas.height - cy, Math.ceil(hgt * out));
    if (cw < 2 || ch < 2) return null;
    const ctx = canvas.getContext("2d");
    const band = Math.max(3, Math.round(4 * out));
    const y0 = Math.max(0, cy - band - 1), ha = Math.max(0, cy - 1 - y0);
    const y1 = Math.min(canvas.height, cy + ch + 1), hb = Math.max(0, Math.min(canvas.height, y1 + band) - y1);
    const read = (y, n) => (n > 0 ? ctx.getImageData(cx, y, cw, n).data : null);
    const A = read(y0, ha), B = read(y1, hb);
    // Dominant colour of a band (4 bits per channel), then per column the pixel nearest to it.
    const column = (D, n) => {
      if (!D) return null;
      const counts = new Map();
      for (let i = 0; i < D.length; i += 4) { const k = (D[i] >> 4) * 256 + (D[i + 1] >> 4) * 16 + (D[i + 2] >> 4); counts.set(k, (counts.get(k) || 0) + 1); }
      let best = -1, bc = 0;
      for (const [k, c] of counts) if (c > bc) { best = k; bc = c; }
      let sr = 0, sg = 0, sb = 0, sn = 0;
      for (let i = 0; i < D.length; i += 4) { if ((D[i] >> 4) * 256 + (D[i + 1] >> 4) * 16 + (D[i + 2] >> 4) === best) { sr += D[i]; sg += D[i + 1]; sb += D[i + 2]; sn++; } }
      const m = [Math.round(sr / sn), Math.round(sg / sn), Math.round(sb / sn)]; // exact average of the background pixels (no rounding error, so no faint box)
      const pick = new Uint8ClampedArray(cw * 3);
      for (let c = 0; c < cw; c++) {
        let bd = Infinity, bi = 0;
        for (let r = 0; r < n; r++) { const i = (r * cw + c) * 4, d = Math.abs(D[i] - m[0]) + Math.abs(D[i + 1] - m[1]) + Math.abs(D[i + 2] - m[2]); if (d < bd) { bd = d; bi = i; } }
        if (bd > 14) { pick[c * 3] = m[0]; pick[c * 3 + 1] = m[1]; pick[c * 3 + 2] = m[2]; } // column is all text: use the plain background colour
        else { pick[c * 3] = D[bi]; pick[c * 3 + 1] = D[bi + 1]; pick[c * 3 + 2] = D[bi + 2]; }
      }
      return pick;
    };
    const above = column(A, ha) || column(B, hb), below = column(B, hb) || above;
    if (!above) return null;
    const img = new ImageData(cw, ch);
    for (let r = 0; r < ch; r++) {
      const t = (r + 0.5) / ch;
      for (let c = 0; c < cw; c++) {
        const i = (r * cw + c) * 4, k = c * 3;
        img.data[i] = above[k] * (1 - t) + below[k] * t;
        img.data[i + 1] = above[k + 1] * (1 - t) + below[k + 1] * t;
        img.data[i + 2] = above[k + 2] * (1 - t) + below[k + 2] * t;
        img.data[i + 3] = 255;
      }
    }
    const tmp = document.createElement("canvas"); tmp.width = cw; tmp.height = ch;
    tmp.getContext("2d").putImageData(img, 0, 0);
    return tmp.toDataURL("image/png");
  } catch { return null; }
}

function replaceOnPage() {
  if (!vip) return upgradeNote("Find and replace is a VIP tool.");
  const find = findInput.value;
  if (!find) return say("info", "Type the text to find first.");
  let n = 0;
  stage.querySelectorAll(".overlay input.tl:not(.added)").forEach((el) => {
    if (el.value.includes(find)) { el.value = el.value.split(find).join(replInput.value); el.dispatchEvent(new Event("input")); n++; }
  });
  say(n ? "success" : "info", n ? `Replaced in ${n} line${n === 1 ? "" : "s"} on this page.` : "No matches on this page.");
}

async function renderEditPage() {
  const mine = ++renderSeq;
  pageCtx = null;
  stage.replaceChildren(h("p", { class: "muted" }, "Rendering page..."));
  const page = await pdf.getPage(editPage + 1);
  const base = page.getViewport({ scale: 1 });
  const avail = compare ? Math.max(200, ((stage.clientWidth || root.clientWidth || 900) - 32 - 16) / 2 - 4) : Math.max(280, Math.min(1100, (stage.clientWidth || root.clientWidth || 900) - 48));
  const scale = Math.min(1.6, avail / base.width) * (Number(zoomSel.value) || 1);
  setTarget(null);
  const css = page.getViewport({ scale });
  const out = Math.min(2, window.devicePixelRatio || 1);
  const rv = page.getViewport({ scale: scale * out });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(rv.width); canvas.height = Math.floor(rv.height);
  canvas.style.width = `${css.width}px`; canvas.style.height = `${css.height}px`;
  await page.render({ canvas, canvasContext: canvas.getContext("2d", { willReadFrequently: true }), viewport: rv }).promise;
  if (mine !== renderSeq) return;
  const overlay = h("div", { class: `overlay mode-${mode}`, style: `width:${css.width}px;height:${css.height}px` });
  const wrap = h("div", { class: "page-wrap", style: `width:${css.width}px;height:${css.height}px` }, canvas, overlay);
  const rotated = page.rotate % 360 !== 0;
  let shown = wrap;
  if (compare) {
    // The canvas always shows the page as it is now (edits are only an overlay), so a copy of it is the "before".
    const copy = document.createElement("canvas");
    copy.width = canvas.width; copy.height = canvas.height; copy.style.width = canvas.style.width; copy.style.height = canvas.style.height;
    copy.getContext("2d").drawImage(canvas, 0, 0);
    shown = h("div", { class: "compare-row" },
      h("div", { class: "cmp-col" }, h("div", { class: "cmp-label" }, "Original page"), h("div", { class: "page-wrap", style: `width:${css.width}px;height:${css.height}px` }, copy)),
      h("div", { class: "cmp-col" }, h("div", { class: "cmp-label" }, "Your edited page"), wrap));
  }
  stage.replaceChildren(...(rotated ? [alertBox("info", "This page is rotated, so editing is off for it. Rotate it back in Organize pages first.")] : []), shown);
  if (rotated) { overlay.remove(); return; }

  const content = await page.getTextContent();
  if (mine !== renderSeq) return;
  const st = stateFor(false);
  const pos = (x, y) => css.convertToViewportPoint(x, y);
  const marks = await readEditMarks(bytes, editPage);
  if (mine !== renderSeq) return;
  const textLines = groupTextLines(dropCoveredText(content.items, marks));
  const gfx = sv("svg", { class: "gfx", width: css.width, height: css.height });
  overlay.append(gfx);

  const paintInk = (s) => sv("polyline", { points: s.pts.map((p) => css.convertToViewportPoint(p[0], p[1]).join(",")).join(" "), fill: "none", stroke: `rgb(${s.color.join(",")})`, "stroke-width": s.width * scale, "stroke-linecap": "round", "stroke-linejoin": "round" });
  const paintMark = (m) => {
    const [x1, y1] = css.convertToViewportPoint(m.x, m.y + m.h), [x2, y2] = css.convertToViewportPoint(m.x + m.w, m.y);
    const rgb = `rgb(${m.color.join(",")})`;
    if (m.kind === "highlight") return sv("rect", { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), fill: rgb, opacity: 0.45, style: "mix-blend-mode:multiply" });
    const yy = css.convertToViewportPoint(m.x, m.y + m.h * (m.kind === "strike" ? 0.42 : 0.1))[1];
    return sv("line", { x1: Math.min(x1, x2), x2: Math.max(x1, x2), y1: yy, y2: yy, stroke: rgb, "stroke-width": Math.max(0.8, m.h * 0.07) * scale, "stroke-linecap": "round" });
  };
  for (const m of st?.marks || []) gfx.append(paintMark(m));
  for (const s of st?.ink || []) gfx.append(paintInk(s));

  const fontObj = (id) => { try { return page.commonObjs.has(id) ? page.commonObjs.get(id) : null; } catch { return null; } };
  for (const line of textLines) {
    const saved = st?.lines[line.id];
    const [vx, vy] = pos(line.x, line.y);
    const fs0 = line.size * scale;
    // The erased area covers only this line's own glyphs (descender to ascender) and never reaches into the lines above or below.
    let yBot = line.y - 0.42 * line.size, yTop = line.y + 0.8 * line.size;
    for (const nb of textLines) {
      if (nb === line || !(line.x < nb.x + nb.width && nb.x < line.x + line.width)) continue;
      if (nb.y > line.y + line.size * 0.3) yTop = Math.min(yTop, nb.y - 0.42 * nb.size);
      else if (nb.y < line.y - line.size * 0.3) yBot = Math.max(yBot, nb.y + 0.8 * nb.size);
    }
    if (yTop - yBot < line.size * 0.45) { yBot = line.y - 0.42 * line.size; yTop = line.y + 0.8 * line.size; }
    const pTop = pos(line.x, yTop)[1], pBot = pos(line.x, yBot)[1];
    const patchBox = { left: vx - 1.5 * scale, top: pTop, w: (line.width + 3) * scale, h: pBot - pTop };
    let patchEl = null, fmt = saved ? saved.fmt : null, baseKey = saved ? saved.baseKey : "";
    const keyOf = (f) => JSON.stringify([f.fam, f.b, f.i, f.size, f.color]);
    const showPatch = (url) => {
      patchEl?.remove(); patchEl = null;
      if (!url) return;
      patchEl = h("img", { class: "patch", alt: "", src: url, style: `left:${patchBox.left}px;top:${patchBox.top}px;width:${patchBox.w}px;height:${patchBox.h}px` });
      overlay.insertBefore(patchEl, input);
    };
    // Detected lazily (first focus) so opening a busy page stays fast.
    const getFmt = () => {
      if (fmt) return fmt;
      const fo = fontObj(line.font);
      const cls = classifyFont(fo?.name || fo?.loadedName || "", content.styles?.[line.font]?.fontFamily);
      cls.b = cls.b || !!fo?.bold; cls.i = cls.i || !!fo?.italic;
      const bg = sampleBg(canvas, out, vx - 3, vy - fs0 * 0.3);
      const color = detectColor(canvas, out, vx, vy - fs0 * 0.9, line.width * scale, fs0 * 1.1, bg) || (luminance(bg) < 128 ? [255, 255, 255] : [0, 0, 0]);
      fmt = { ...cls, size: line.size, color, k: 1 };
      fmt.k = fitFactor(line.width, textW(fmt, line.size, line.text));
      baseKey = keyOf(fmt);
      return fmt;
    };
    const input = h("input", { class: `tl${saved ? " edited" : ""}`, type: "text", value: saved ? saved.text : line.text, spellcheck: "false", "aria-label": "Edit text line",
      style: `left:${vx}px;top:${vy - fs0 * 0.92}px;width:${Math.max(line.width * scale + 8, 24)}px;height:${fs0 * 1.3}px;font-size:${fs0}px` });
    const restyle = () => {
      const f = getFmt(), fs = f.size * scale;
      const tw = textW(f, fs, input.value) * f.k;
      Object.assign(input.style, { fontFamily: FONT_CSS[f.fam], fontWeight: f.b ? "700" : "400", fontStyle: f.i ? "italic" : "normal", fontSize: `${fs}px`,
        top: `${vy - fs * 0.92}px`, height: `${fs * 1.3}px`, width: `${(Math.max(line.width * scale + 8, tw + 12)) / f.k}px`, transform: f.k !== 1 ? `scaleX(${f.k})` : "", transformOrigin: "left center",
        color: input.classList.contains("edited") ? `rgb(${f.color})` : "" });
    };
    const commitLine = () => {
      const s = stateFor(true), f = getFmt(), prev = s.lines[line.id];
      if (input.value === line.text && keyOf(f) === baseKey) { delete s.lines[line.id]; input.classList.remove("edited"); showPatch(null); }
      else {
        const bg = prev?.bg || sampleBg(canvas, out, vx - 3, vy - fs0 * 0.3);
        const fresh = prev && prev.g === 2;
        const patch = fresh ? prev.patch : makePatch(canvas, out, patchBox.left, patchBox.top, patchBox.w, patchBox.h);
        s.lines[line.id] = { g: 2, x: line.x, y: line.y, cy: yBot, ch: yTop - yBot, osize: line.size, width: line.width, orig: line.text, text: input.value, bg, patch, fmt: f, baseKey };
        if (!fresh) showPatch(patch);
        input.classList.add("edited");
      }
      restyle(); updatePending();
    };
    const lineTarget = { label: `"${line.text.slice(0, 24)}${line.text.length > 24 ? "..." : ""}"`, get fmt() { return getFmt(); },
      update(patch) {
        const f = getFmt(); Object.assign(f, patch);
        if (patch.fam || "b" in patch || "i" in patch) f.k = fitFactor(line.width, textW(f, line.size, line.text));
        commitLine();
      } };
    input.addEventListener("focus", () => { getFmt(); setTarget(lineTarget); if (!budget.canSpend(1)) upgradeNote(`You have used all ${budget.limit} free characters of Edit text. VIP has no limit.`); });
    // Every character deleted, added or spaced is charged once; a paste or a big delete that does not fit is refused whole. Undo/redo and "Reset this page" do not give characters back.
    let lastVal = input.value;
    input.readOnly = !budget.canSpend(1);
    input.addEventListener("input", () => {
      const cost = stepCost(lastVal, input.value);
      if (cost && !budget.canSpend(cost)) {
        input.value = lastVal;
        return upgradeNote(budget.left > 0 ? `That change needs ${cost} characters but you only have ${budget.left} left. VIP has no limit.` : `You have used all ${budget.limit} free characters of Edit text. VIP has no limit.`);
      }
      budget.spend(cost); lastVal = input.value; commitLine();
    });
    overlay.append(input);
    if (saved) { if (saved.g !== 2) { saved.patch = makePatch(canvas, out, patchBox.left, patchBox.top, patchBox.w, patchBox.h); saved.g = 2; saved.cy = yBot; saved.ch = yTop - yBot; } showPatch(saved.patch); restyle(); }
  }

  // Added text: can be moved with the handle on its left.
  const addBox = (item) => {
    let [vx, vy] = pos(item.x, item.y);
    const input = h("input", { class: "tl added edited", type: "text", value: item.text, "aria-label": "New text", spellcheck: "false" });
    const place = () => { box.style.left = `${vx}px`; box.style.top = `${vy - item.fmt.size * scale * 0.92}px`; };
    const restyle = () => {
      const f = item.fmt, fs = f.size * scale;
      Object.assign(input.style, { fontFamily: FONT_CSS[f.fam], fontWeight: f.b ? "700" : "400", fontStyle: f.i ? "italic" : "normal", fontSize: `${fs}px`, height: `${fs * 1.3}px`,
        width: `${Math.max(120, textW(f, fs, input.value) + 16)}px`, color: `rgb(${f.color})` });
      place();
    };
    const t = { label: "new text", get fmt() { return item.fmt; }, update(patch) { Object.assign(item.fmt, patch); restyle(); updatePending(); } };
    input.addEventListener("input", () => { item.text = input.value; restyle(); updatePending(); });
    input.addEventListener("focus", () => setTarget(t));
    const grip = h("span", { class: "grip", title: "Drag to move", "aria-label": "Move this text" }, "\u2725");
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      const sx = e.clientX, sy = e.clientY, ox = vx, oy = vy;
      const move = (ev) => { vx = Math.max(0, Math.min(css.width - 24, ox + ev.clientX - sx)); vy = Math.max(0, Math.min(css.height, oy + ev.clientY - sy)); place(); };
      const up = () => {
        grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); grip.removeEventListener("pointercancel", up);
        const [px, py] = css.convertToPdfPoint(vx, vy);
        item.x = px; item.y = py; updatePending();
      };
      grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up); grip.addEventListener("pointercancel", up);
    });
    const del = h("button", { type: "button", class: "mini-x", title: "Remove", "aria-label": "Remove new text", onclick: () => { const s = stateFor(true); s.added = s.added.filter((a) => a !== item); box.remove(); setTarget(null); updatePending(); } }, "\u00d7");
    const box = h("div", { class: "added-box" }, grip, input, del);
    overlay.append(box);
    restyle();
    return input;
  };
  const coverBox = (c) => {
    const [x1, y1] = css.convertToViewportPoint(c.x, c.y);
    const [x2, y2] = css.convertToViewportPoint(c.x + c.w, c.y + c.h);
    const del = h("button", { type: "button", class: "mini-x", title: "Remove", "aria-label": "Remove erased area", onclick: () => { const s = stateFor(true); s.covers = s.covers.filter((v) => v !== c); box.remove(); updatePending(); } }, "\u00d7");
    const box = h("div", { class: "cover-box", style: `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px;background:${c.png ? `url(${c.png}) 0 0/100% 100% no-repeat` : `rgb(${c.color})`}` }, del);
    overlay.append(box);
  };
  // Placed signature: a movable, resizable vector drawing (transparent background, crisp at any size).
  const addSig = (item) => {
    const sig = item.sig;
    let [vx, vy] = pos(item.x, item.y + item.h);
    let wpx = item.w * scale, hpx = item.h * scale;
    const svg = sv("svg", { viewBox: `0 0 ${sig.w0} ${sig.h0}`, preserveAspectRatio: "none" });
    for (const k of sig.strokes) svg.append(sv("polyline", { points: k.pts.map(([u, v]) => `${u},${sig.h0 - v}`).join(" "), fill: "none", stroke: `rgb(${k.color.join(",")})`, "stroke-width": k.width, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    const handle = h("span", { class: "sig-handle", title: "Drag to resize", "aria-label": "Resize signature" });
    const del = h("button", { type: "button", class: "mini-x", title: "Remove", "aria-label": "Remove signature", onclick: () => { const s2 = stateFor(true); s2.sigs = s2.sigs.filter((g) => g !== item); box.remove(); updatePending(); } }, "\u00d7");
    const sizeNote = h("span", { class: "sig-pct" });
    const slider = h("input", { type: "range", class: "sig-slider", min: "40", step: "1", "aria-label": "Signature size" });
    const mkBtn = (txt, label, d) => h("button", { type: "button", class: "sig-step", title: label, "aria-label": label, onclick: () => setWidth(wpx * d) }, txt);
    const sizer = h("div", { class: "sig-size" }, mkBtn("\u2212", "Smaller", 0.9), slider, mkBtn("+", "Bigger", 1.1), sizeNote);
    const box = h("div", { class: "sig-box", tabindex: "0", title: "Drag to move. Use the corner, the slider or the +/- keys to resize." }, svg, handle, del, sizer);
    const place = () => {
      Object.assign(box.style, { left: `${vx}px`, top: `${vy}px`, width: `${wpx}px`, height: `${hpx}px` });
      slider.max = String(Math.round(css.width)); slider.value = String(Math.round(wpx));
      sizeNote.textContent = `${Math.round((wpx / css.width) * 100)}%`;
      box.classList.toggle("ctl-above", vy + hpx + 46 > css.height && vy > 46);
    };
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const begin = (e, onMove, onEnd) => {
      e.preventDefault(); e.stopPropagation();
      const t = e.currentTarget, sx = e.clientX, sy = e.clientY;
      t.setPointerCapture(e.pointerId);
      const move = (ev) => onMove(ev.clientX - sx, ev.clientY - sy);
      const up = () => { t.removeEventListener("pointermove", move); t.removeEventListener("pointerup", up); t.removeEventListener("pointercancel", up); onEnd(); };
      t.addEventListener("pointermove", move); t.addEventListener("pointerup", up); t.addEventListener("pointercancel", up);
    };
    const rememberW = () => { try { localStorage.setItem(`sf_sigw_${sessionKey}`, String(Math.round(item.w))); } catch { /* ignore */ } };
    const commit = () => { item.w = wpx / scale; item.h = hpx / scale; const [px, py] = css.convertToPdfPoint(vx, vy + hpx); item.x = px; item.y = py; rememberW(); updatePending(); };
    // Resize from the centre-left anchor: keeps the signature on the page and the same shape.
    const setWidth = (w) => {
      wpx = clamp(w, 24, css.width); hpx = (wpx * sig.h0) / sig.w0;
      if (hpx > css.height) { hpx = css.height; wpx = (hpx * sig.w0) / sig.h0; }
      vx = clamp(vx, 0, css.width - wpx); vy = clamp(vy, 0, css.height - hpx); place(); commit();
    };
    slider.addEventListener("input", () => setWidth(Number(slider.value)));
    box.addEventListener("keydown", (e) => {
      if (e.target !== box) return;
      if (e.key === "+" || e.key === "=") { e.preventDefault(); setWidth(wpx * 1.1); }
      else if (e.key === "-" || e.key === "_") { e.preventDefault(); setWidth(wpx * 0.9); }
      else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); del.click(); }
    });
    box.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".sig-handle, .mini-x, .sig-size")) return;
      box.focus({ preventScroll: true });
      const ox = vx, oy = vy;
      begin(e, (dx, dy) => { vx = clamp(ox + dx, 0, css.width - wpx); vy = clamp(oy + dy, 0, css.height - hpx); place(); }, commit);
    });
    handle.addEventListener("pointerdown", (e) => {
      const ow = wpx;
      begin(e, (dx) => { wpx = clamp(ow + dx, 24, css.width - vx); hpx = (wpx * sig.h0) / sig.w0; if (vy + hpx > css.height) { hpx = css.height - vy; wpx = (hpx * sig.w0) / sig.h0; } place(); }, commit);
    });
    place();
    overlay.append(box);
  };
  pageCtx = {
    placeSig(sig) {
      let remembered = 0; try { remembered = Number(localStorage.getItem(`sf_sigw_${sessionKey}`)) || 0; } catch { /* ignore */ }
      const w = Math.min(remembered || 180, (css.width / scale) * 0.9), hh = (w * sig.h0) / sig.w0;
      const [cx, cy] = css.convertToPdfPoint(css.width / 2, css.height / 2);
      const item = { seq: nextKey(), x: cx - w / 2, y: cy - hh / 2, w, h: hh, sig };
      stateFor(true).sigs.push(item);
      addSig(item);
      updatePending();
    },
  };
  for (const a of st?.added || []) addBox(a);
  for (const g of st?.sigs || []) addSig(g);
  for (const c of st?.covers || []) coverBox(c);

  // Delete picture: pictures found on the page become clickable boxes; clicking one covers it with the page background.
  if (mode === "image") {
    try {
      const lib = await pdfjs();
      const boxes = imageBoxes(await page.getOperatorList(), lib.OPS);
      if (mine !== renderSeq) return;
      const covered = (b) => (st?.covers || []).some((c) => Math.abs(c.x - b.x) <= 1.5 && Math.abs(c.y - b.y) <= 1.5 && Math.abs(c.w - b.w) <= 3 && Math.abs(c.h - b.h) <= 3);
      const fresh = boxes.filter((b) => !covered(b));
      if (!boxes.length) say("info", "No separate pictures were found on this page. For a scanned page the whole page is one picture: use Erase area or delete the page.");
      for (const b of fresh) {
        const [x1, y1] = css.convertToViewportPoint(b.x, b.y + b.h), [x2, y2] = css.convertToViewportPoint(b.x + b.w, b.y);
        const l = Math.min(x1, x2), t = Math.min(y1, y2), w = Math.abs(x2 - x1), hh = Math.abs(y2 - y1);
        const hit = h("button", { type: "button", class: "img-hit", title: "Click to delete this picture", "aria-label": "Delete this picture", style: `left:${l}px;top:${t}px;width:${w}px;height:${hh}px`,
          onclick: () => {
            const outside = [[l - 3, t - 3], [l + w + 3, t - 3], [l - 3, t + hh + 3], [l + w + 3, t + hh + 3]].find(([x, y]) => x >= 0 && y >= 0 && x < css.width && y < css.height);
            const c = { x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2, color: outside ? sampleBg(canvas, out, outside[0], outside[1]) : [255, 255, 255], png: null };
            stateFor(true).covers.push(c);
            hit.remove(); coverBox(c); updatePending();
          } });
        overlay.append(hit);
      }
    } catch { say("info", "Pictures could not be detected on this page. Use Erase area instead."); }
  }

  // Add-text, draw, highlight and erase tools act on the empty overlay.
  let drag = null, stroke = null;
  const rel = (e) => { const r = overlay.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  overlay.addEventListener("pointerdown", (e) => {
    if (e.target.closest?.("input, button, .added-box, .img-hit, .sig-box")) return;
    const [x, y] = rel(e);
    if (mode === "add") {
      const fmt = { ...defaults, color: [...defaults.color], k: 1 };
      const [px, py] = css.convertToPdfPoint(x, y + fmt.size * scale * 0.85);
      const item = { id: nextKey(), x: px, y: py, text: "", fmt };
      stateFor(true).added.push(item);
      addBox(item).focus();
      e.preventDefault();
    } else if (mode === "erase" || MARKS.includes(mode)) {
      overlay.setPointerCapture(e.pointerId);
      drag = { x, y, el: h("div", { class: "erase-preview", style: MARKS.includes(mode) ? `border-color:${toolColors[mode]};background:${toolColors[mode]}33` : "" }) };
      overlay.append(drag.el);
    } else if (mode === "draw") {
      overlay.setPointerCapture(e.pointerId);
      stroke = { cp: [[x, y]], el: sv("polyline", { fill: "none", stroke: toolColors.draw, "stroke-width": penWidthValue * scale, "stroke-linecap": "round", "stroke-linejoin": "round", points: `${x},${y}` }) };
      gfx.append(stroke.el);
      e.preventDefault();
    }
  });
  overlay.addEventListener("pointermove", (e) => {
    const [x, y] = rel(e);
    if (stroke) {
      const last = stroke.cp[stroke.cp.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) >= 1.5) { stroke.cp.push([x, y]); stroke.el.setAttribute("points", stroke.cp.map((p) => p.join(",")).join(" ")); }
    } else if (drag) {
      Object.assign(drag.el.style, { left: `${Math.min(x, drag.x)}px`, top: `${Math.min(y, drag.y)}px`, width: `${Math.abs(x - drag.x)}px`, height: `${Math.abs(y - drag.y)}px` });
    }
  });
  const finish = (e) => {
    if (stroke) {
      const s = stroke; stroke = null;
      if (s.cp.length === 1) s.cp.push([s.cp[0][0] + 0.1, s.cp[0][1]]);
      const item = { seq: nextKey(), t: Date.now(), pts: s.cp.map(([x, y]) => css.convertToPdfPoint(x, y).map((v) => Math.round(v * 100) / 100)), color: hexToRgb(toolColors.draw), width: penWidthValue };
      stateFor(true).ink.push(item);
      s.el.replaceWith(paintInk(item));
      updatePending();
      return;
    }
    if (!drag) return;
    const [x, y] = rel(e);
    let l = Math.min(x, drag.x), t = Math.min(y, drag.y), w = Math.abs(x - drag.x), hgt = Math.abs(y - drag.y);
    drag.el.remove(); drag = null;
    if (mode === "erase") {
      if (w < 5 || hgt < 5) return;
      const [ax, ay] = css.convertToPdfPoint(l, t + hgt);
      const [bx, by] = css.convertToPdfPoint(l + w, t);
      const c = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay), color: sampleBg(canvas, out, l - 3, t + hgt / 2), png: makePatch(canvas, out, l, t, w, hgt) };
      stateFor(true).covers.push(c);
      coverBox(c);
      updatePending();
    } else if (MARKS.includes(mode)) {
      if (w < 5) return;
      if (hgt < 14) { t -= (14 - hgt) / 2; hgt = 14; } // a quick drag along a line still marks the whole line
      const [ax, ay] = css.convertToPdfPoint(l, t + hgt), [bx, by] = css.convertToPdfPoint(l + w, t);
      const r = snapToText({ x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) }, textLines);
      const m = { seq: nextKey(), kind: mode, x: r.x, y: r.y, w: r.w, h: r.h, color: hexToRgb(toolColors[mode]) };
      stateFor(true).marks.push(m);
      gfx.append(paintMark(m));
      updatePending();
    }
  };
  overlay.addEventListener("pointerup", finish);
  overlay.addEventListener("pointercancel", () => { drag?.el.remove(); drag = null; stroke?.el.remove(); stroke = null; });
}

$("#app").replaceChildren(root);
pendingSession = await readSession();
renderShell();
loadSig();
const startHint = START.hint === "merge" ? "To merge PDFs: open your first PDF, then press + Merge a PDF to bring in the others."
  : START.tab === "watermark" ? "Open a PDF to add a watermark to every page."
    : params.get("tool") === "draw" ? "Open a PDF, then draw or sign right on the page."
      : params.get("tool") === "highlight" ? "Open a PDF, then drag across text to highlight it." : "";
if (startHint && !pendingSession) say("info", startHint);
if (params.get("file")) {
  const passed = await takeHandoff();
  history.replaceState(null, "", location.pathname);
  if (passed) await loadFile(passed);
}

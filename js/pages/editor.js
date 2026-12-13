// PDF Editor: page organizer (reorder, rotate, duplicate, delete) and text editor (change, add, erase).
// Everything runs in the browser. Both tabs work on one "current document" that is rebuilt when changes are committed.
import { h, $, fmtBytes, saveBlob } from "../util.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { recordJob } from "../jobs.js";
import { alertBox } from "../ui.js";
import { AppError } from "../util.js";
import { validateFile, openPdf } from "../processing.js";
import { createPages, movePage, duplicatePage, rotatePage, removePage, isChanged, luminance, nextKey } from "../pageOps.js";
import { groupTextLines, exportOrganized, applyEdits, classifyFont, fitFactor, FONT_CSS } from "../pdfTools.js";

const user = await initPage({ access: "user" });
const { limits } = await me(user);
const MAX_PAGES = 300;

// ----- state -----
let file = null, bytes = null, pdf = null, pages = [], thumbs = new Map(), thumbQueue = Promise.resolve();
let tab = "organize", editPage = 0, edits = {}, mode = "text", renderSeq = 0, changedAny = false, usedEdit = false, busy = false;

const messages = h("div");
const say = (kind, text) => messages.replaceChildren(alertBox(kind, text));
const root = h("div", { class: "card wide" });

// ----- loading -----
const picker = h("input", { id: "pdf-file", type: "file", accept: ".pdf,application/pdf", class: "visually-hidden" });
const dropTitle = h("strong", null, "Drop a PDF here");
const dropzone = h("label", { class: "dropzone", for: "pdf-file" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), dropTitle, h("span", { class: "muted small" }, `or click to browse - up to ${limits.max_mb} MB`));
picker.addEventListener("change", () => picker.files[0] && loadFile(picker.files[0]));
["dragenter", "dragover"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove("over"); }));
dropzone.addEventListener("drop", (e) => e.dataTransfer?.files?.[0] && loadFile(e.dataTransfer.files[0]));

async function loadFile(f) {
  say("info", "Opening PDF...");
  try {
    if (!/\.pdf$/i.test(f.name)) throw new AppError("Choose a PDF file (.pdf).");
    await validateFile(f, "pdf", limits.max_mb * 1048576);
    const doc = await openPdf(f);
    if (doc.numPages > MAX_PAGES) throw new AppError(`This PDF has ${doc.numPages} pages. The editor supports up to ${MAX_PAGES}.`);
    file = f; pdf = doc; bytes = new Uint8Array(await f.arrayBuffer());
    pages = createPages(doc.numPages); thumbs = new Map(); edits = {}; editPage = 0; tab = "organize"; changedAny = false; usedEdit = false;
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
  root.querySelectorAll("button, input").forEach((el) => { if (el !== picker) el.disabled = on || el.dataset.off === "1"; });
  if (on) say("info", label || "Working...");
}
const guard = (fn) => async (...a) => {
  if (busy) return;
  try { await fn(...a); } catch (e) { say("error", e.message || "Something went wrong."); } finally { if (busy) setBusy(false); }
};

async function replaceDoc(blob, usedEditing) {
  bytes = new Uint8Array(await blob.arrayBuffer());
  pdf = await openPdf(new File([blob], file.name, { type: "application/pdf" }));
  pages = createPages(pdf.numPages); thumbs = new Map(); thumbQueue = Promise.resolve(); edits = {};
  editPage = Math.min(editPage, pdf.numPages - 1);
  changedAny = true; usedEdit = usedEdit || usedEditing;
}
async function commitOrganize() {
  if (!isChanged(pages, pdf.numPages)) return;
  setBusy(true, "Applying page changes...");
  await replaceDoc(await exportOrganized(bytes, pages), false);
}
async function commitEdits() {
  const ops = buildOps();
  if (!Object.keys(ops).length) return;
  setBusy(true, "Applying text edits...");
  await replaceDoc(await applyEdits(bytes, ops, { flatten: flattenBox.checked, progress: ({ label }) => label && say("info", label) }), true);
}
const commit = () => (tab === "edit" ? commitEdits() : commitOrganize());

const switchTab = guard(async (t) => {
  if (t === tab) return;
  await commit();
  messages.replaceChildren();
  tab = t;
  renderShell();
});

const download = guard(async () => {
  await commit();
  if (!changedAny) return say("info", "No changes yet. Make an edit or change the page order first.");
  const op = usedEdit ? "edit_pdf" : "organize_pdf";
  const blob = new Blob([bytes], { type: "application/pdf" });
  const stem = file.name.replace(/\.[^.]+$/, "").slice(0, 80) || "document";
  saveBlob(blob, `${stem}-${usedEdit ? "edited" : "organized"}.pdf`);
  try {
    await recordJob(user, file, op, blob);
    say("success", `Downloaded (${fmtBytes(blob.size)}) and saved to your history.`);
  } catch (e) {
    say("info", `Downloaded (${fmtBytes(blob.size)}). It could not be saved to history: ${e.message}`);
  }
  renderShell();
});

const closeFile = () => {
  if (!confirm("Close this PDF? Unsaved changes will be lost.")) return;
  file = pdf = bytes = null; pages = []; edits = {}; messages.replaceChildren(); picker.value = "";
  renderShell();
};

// ----- shell -----
const flattenBox = h("input", { type: "checkbox", id: "flatten" });

function renderShell() {
  if (!pdf) {
    root.replaceChildren(h("h2", null, "PDF Editor"),
      h("p", { class: "muted" }, "Open a PDF to reorder, rotate, duplicate or delete pages, and to change, add or erase text. Your file stays in your browser."),
      messages, dropzone, picker);
    return;
  }
  const tabBtn = (key, label) => h("button", { type: "button", class: tab === key ? "on" : "", onclick: () => switchTab(key) }, label);
  root.replaceChildren(
    h("div", { class: "editor-head" },
      h("div", null, h("h2", null, "PDF Editor"), h("p", { class: "muted small" }, `${file.name} - ${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"} - ${fmtBytes(file.size)}`)),
      h("div", { class: "editor-actions" },
        h("button", { type: "button", class: "sec", onclick: closeFile }, "Close"),
        h("button", { type: "button", id: "download", onclick: download }, "Download PDF"))),
    h("div", { class: "tabs" }, tabBtn("organize", "Organize pages"), tabBtn("edit", "Edit text")),
    messages,
    tab === "organize" ? organizerView() : editView());
  if (tab === "edit") renderEditPage();
}

// ----- organizer -----
function getThumb(src) {
  if (!thumbs.has(src)) {
    thumbs.set(src, (thumbQueue = thumbQueue.then(async () => {
      const page = await pdf.getPage(src + 1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 220 / Math.max(base.width, base.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
      return canvas.toDataURL("image/jpeg", 0.75);
    }).catch(() => "")));
  }
  return thumbs.get(src);
}

function organizerView() {
  const grid = h("div", { class: "page-grid" });
  let dragFrom = null;
  const draw = () => {
    grid.replaceChildren(...pages.map((p, i) => {
      const img = h("img", { alt: `Page ${p.src + 1}`, draggable: "false", style: `transform:rotate(${p.rotation}deg)` });
      getThumb(p.src).then((url) => { if (url) img.src = url; });
      const act = (label, glyph, fn, disabled) => h("button", { type: "button", class: "sec icon", title: label, "aria-label": label, disabled, onclick: () => { pages = fn(); draw(); status(); } }, glyph);
      return h("div", { class: "page-card", draggable: "true",
        ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i)); },
        ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("drop"); },
        ondragleave: (e) => e.currentTarget.classList.remove("drop"),
        ondrop: (e) => { e.preventDefault(); if (dragFrom !== null) { pages = movePage(pages, dragFrom, i); dragFrom = null; draw(); status(); } } },
        h("div", { class: "thumb" }, img),
        h("div", { class: "page-no" }, `Position ${i + 1}`, p.src !== i || p.rotation ? h("span", { class: "muted small" }, ` (page ${p.src + 1}${p.rotation ? `, ${p.rotation}\u00b0` : ""})`) : null),
        h("div", { class: "page-tools" },
          act("Move earlier", "\u25c0", () => movePage(pages, i, i - 1), i === 0),
          act("Move later", "\u25b6", () => movePage(pages, i, i + 1), i === pages.length - 1),
          act("Rotate left", "\u21ba", () => rotatePage(pages, i, -90)),
          act("Rotate right", "\u21bb", () => rotatePage(pages, i, 90)),
          act("Duplicate page", "\u29c9", () => duplicatePage(pages, i)),
          act("Delete page", "\u2715", () => removePage(pages, i), pages.length <= 1)));
    }));
  };
  const note = h("p", { class: "muted small" });
  const status = () => { note.textContent = isChanged(pages, pdf.numPages) ? `${pages.length} page${pages.length === 1 ? "" : "s"} in the new document. Changes apply when you download or switch tabs.` : "Drag pages to reorder them, or use the buttons on each page."; };
  draw(); status();
  return h("div", null, note, grid);
}

// ----- text editor -----
const modeBtn = (key, label) => h("button", { type: "button", class: `${mode === key ? "on" : "sec"} mode-btn`, "data-mode": key, onclick: () => { mode = key; renderShell(); } }, label);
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
colorInput.oninput = () => changeFmt({ color: [1, 3, 5].map((i) => parseInt(colorInput.value.slice(i, i + 2), 16)) });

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
  if (!edits[editPage] && create) edits[editPage] = { lines: {}, added: [], covers: [] };
  return edits[editPage];
}
function buildOps() {
  const out = {};
  for (const [pi, st] of Object.entries(edits)) {
    const ops = [];
    for (const l of Object.values(st.lines)) {
      ops.push({ type: "cover", x: l.x - 1.5, y: l.y - l.osize * 0.25, w: l.width + 3, h: l.osize * 1.4, color: l.bg, png: l.patch });
      if (l.text.trim()) ops.push({ type: "text", x: l.x, y: l.y, size: l.fmt.size, text: l.text, color: l.fmt.color, fam: l.fmt.fam, b: l.fmt.b, i: l.fmt.i, k: l.fmt.k });
    }
    for (const c of st.covers) ops.push({ type: "cover", ...c });
    for (const a of st.added) if (a.text.trim()) ops.push({ type: "text", x: a.x, y: a.y, size: a.fmt.size, text: a.text, color: a.fmt.color, fam: a.fmt.fam, b: a.fmt.b, i: a.fmt.i, k: 1 });
    if (ops.length) out[pi] = ops;
  }
  return out;
}
const countPending = () => Object.values(buildOps()).reduce((n, o) => n + o.length, 0);
const updatePending = () => { const n = countPending(); pendingNote.textContent = n ? `${n} edit${n === 1 ? "" : "s"} pending` : "No edits yet"; };
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function editView() {
  const go = (n) => { editPage = Math.max(0, Math.min(pdf.numPages - 1, n)); pageInput.value = editPage + 1; renderEditPage(); };
  pageInput.max = pdf.numPages; pageInput.value = editPage + 1;
  pageInput.onchange = () => go((Number(pageInput.value) || 1) - 1);
  zoomSel.onchange = () => renderEditPage();
  setTarget(null);
  updatePending();
  return h("div", null,
    h("div", { class: "edit-toolbar" },
      h("div", { class: "mode-group", role: "group", "aria-label": "Tool" }, modeBtn("text", "Edit text"), modeBtn("add", "Add text"), modeBtn("erase", "Erase area")),
      h("div", { class: "page-nav" },
        h("button", { type: "button", class: "sec", disabled: editPage === 0, onclick: () => go(editPage - 1) }, "Prev"),
        h("span", null, "Page"), pageInput, h("span", { class: "muted" }, `of ${pdf.numPages}`),
        h("button", { type: "button", class: "sec", disabled: editPage >= pdf.numPages - 1, onclick: () => go(editPage + 1) }, "Next")),
      h("div", { class: "page-nav" }, h("label", { for: "tzoom" }, "Zoom"), zoomSel),
      h("button", { type: "button", class: "sec", onclick: () => { delete edits[editPage]; renderEditPage(); updatePending(); } }, "Reset this page"),
      pendingNote),
    mode !== "erase" ? h("div", { class: "edit-toolbar fmt-bar" },
      famSel, boldBtn, italicBtn, h("label", { for: "tsize" }, "Size"), sizeInput, h("label", { for: "tcolor" }, "Color"), colorInput, fmtLabel,
      mode === "text" ? h("div", { class: "find-box" }, findInput, replInput, h("button", { type: "button", class: "sec", onclick: replaceOnPage }, "Replace on page")) : null) : null,
    h("p", { class: "muted small" }, mode === "text" ? "Click a line to edit it. SmartFile detects its font, size and color; adjust them in the bar if needed. Clear a line to delete it." : mode === "add" ? "Click anywhere on the page to place a new text box, then type." : "Drag a rectangle over text or an image to erase it."),
    h("label", { class: "check", for: "flatten" }, flattenBox, " Permanently remove original content under edits (turns edited pages into images)"),
    stage);
}

function sampleBg(canvas, out, x, y) {
  try {
    const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x * out)));
    const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y * out)));
    const d = canvas.getContext("2d").getImageData(px, py, 1, 1).data;
    return [d[0], d[1], d[2]];
  } catch { return [255, 255, 255]; }
}

// Rebuilds the background under a text line / erased area from the pixels just above and below it
// (blended top to bottom), so erased text leaves a natural fill instead of a solid box. Returns a PNG data URL.
function makePatch(canvas, out, left, top, w, hgt) {
  try {
    const cx = Math.max(0, Math.floor(left * out)), cy = Math.max(0, Math.floor(top * out));
    const cw = Math.min(canvas.width - cx, Math.ceil(w * out)), ch = Math.min(canvas.height - cy, Math.ceil(hgt * out));
    if (cw < 2 || ch < 2) return null;
    const ctx = canvas.getContext("2d");
    const above = ctx.getImageData(cx, Math.max(0, cy - 2), cw, 1).data;
    const below = ctx.getImageData(cx, Math.min(canvas.height - 1, cy + ch + 1), cw, 1).data;
    const img = new ImageData(cw, ch);
    for (let r = 0; r < ch; r++) {
      const t = (r + 0.5) / ch;
      for (let c = 0; c < cw; c++) {
        const i = (r * cw + c) * 4, k = c * 4;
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
  stage.replaceChildren(h("p", { class: "muted" }, "Rendering page..."));
  const page = await pdf.getPage(editPage + 1);
  const base = page.getViewport({ scale: 1 });
  const avail = Math.max(280, Math.min(900, (root.clientWidth || 900) - 40));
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
  stage.replaceChildren(...(rotated ? [alertBox("info", "This page is rotated, so text editing is off for it. Rotate it back in Organize pages first.")] : []), wrap);
  if (rotated) { overlay.remove(); return; }

  const content = await page.getTextContent();
  if (mine !== renderSeq) return;
  const st = stateFor(false);
  const pos = (x, y) => css.convertToViewportPoint(x, y);

  const fontObj = (id) => { try { return page.commonObjs.has(id) ? page.commonObjs.get(id) : null; } catch { return null; } };
  for (const line of groupTextLines(content.items)) {
    const saved = st?.lines[line.id];
    const [vx, vy] = pos(line.x, line.y);
    const fs0 = line.size * scale;
    const patchBox = { left: vx - 1.5 * scale, top: vy - 1.15 * fs0, w: (line.width + 3) * scale, h: 1.4 * fs0 };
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
    const commit = () => {
      const s = stateFor(true), f = getFmt(), prev = s.lines[line.id];
      if (input.value === line.text && keyOf(f) === baseKey) { delete s.lines[line.id]; input.classList.remove("edited"); showPatch(null); }
      else {
        const bg = prev?.bg || sampleBg(canvas, out, vx - 3, vy - fs0 * 0.3);
        const patch = prev ? prev.patch : makePatch(canvas, out, patchBox.left, patchBox.top, patchBox.w, patchBox.h);
        s.lines[line.id] = { x: line.x, y: line.y, osize: line.size, width: line.width, orig: line.text, text: input.value, bg, patch, fmt: f, baseKey };
        if (!prev) showPatch(patch);
        input.classList.add("edited");
      }
      restyle(); updatePending();
    };
    const lineTarget = { label: `"${line.text.slice(0, 24)}${line.text.length > 24 ? "..." : ""}"`, get fmt() { return getFmt(); },
      update(patch) {
        const f = getFmt(); Object.assign(f, patch);
        if (patch.fam || "b" in patch || "i" in patch) f.k = fitFactor(line.width, textW(f, line.size, line.text));
        commit();
      } };
    input.addEventListener("focus", () => { getFmt(); setTarget(lineTarget); });
    input.addEventListener("input", commit);
    overlay.append(input);
    if (saved) { showPatch(saved.patch); restyle(); }
  }

  const addBox = (item) => {
    const [vx, vy] = pos(item.x, item.y);
    const input = h("input", { class: "tl added edited", type: "text", value: item.text, "aria-label": "New text", spellcheck: "false" });
    const restyle = () => {
      const f = item.fmt, fs = f.size * scale;
      Object.assign(input.style, { fontFamily: FONT_CSS[f.fam], fontWeight: f.b ? "700" : "400", fontStyle: f.i ? "italic" : "normal", fontSize: `${fs}px`, height: `${fs * 1.3}px`,
        width: `${Math.max(120, textW(f, fs, input.value) + 16)}px`, color: `rgb(${f.color})` });
      box.style.top = `${vy - fs * 0.92}px`;
    };
    const t = { label: "new text", get fmt() { return item.fmt; }, update(patch) { Object.assign(item.fmt, patch); restyle(); updatePending(); } };
    input.addEventListener("input", () => { item.text = input.value; restyle(); updatePending(); });
    input.addEventListener("focus", () => setTarget(t));
    const del = h("button", { type: "button", class: "mini-x", title: "Remove", "aria-label": "Remove new text", onclick: () => { const s = stateFor(true); s.added = s.added.filter((a) => a !== item); box.remove(); setTarget(null); updatePending(); } }, "\u00d7");
    const box = h("div", { class: "added-box", style: `left:${vx}px;top:${vy}px` }, input, del);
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
  for (const a of st?.added || []) addBox(a);
  for (const c of st?.covers || []) coverBox(c);

  // Add-text and erase tools act on the empty overlay.
  let drag = null;
  const rel = (e) => { const r = overlay.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  overlay.addEventListener("pointerdown", (e) => {
    if (e.target !== overlay) return;
    const [x, y] = rel(e);
    if (mode === "add") {
      const fmt = { ...defaults, color: [...defaults.color], k: 1 };
      const [px, py] = css.convertToPdfPoint(x, y + fmt.size * scale * 0.85);
      const item = { id: nextKey(), x: px, y: py, text: "", fmt };
      stateFor(true).added.push(item);
      addBox(item).focus();
      e.preventDefault();
    } else if (mode === "erase") {
      overlay.setPointerCapture(e.pointerId);
      drag = { x, y, el: h("div", { class: "erase-preview" }) };
      overlay.append(drag.el);
    }
  });
  overlay.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const [x, y] = rel(e);
    Object.assign(drag.el.style, { left: `${Math.min(x, drag.x)}px`, top: `${Math.min(y, drag.y)}px`, width: `${Math.abs(x - drag.x)}px`, height: `${Math.abs(y - drag.y)}px` });
  });
  const finish = (e) => {
    if (!drag) return;
    const [x, y] = rel(e);
    const l = Math.min(x, drag.x), t = Math.min(y, drag.y), w = Math.abs(x - drag.x), hgt = Math.abs(y - drag.y);
    drag.el.remove(); drag = null;
    if (w < 5 || hgt < 5) return;
    const [ax, ay] = css.convertToPdfPoint(l, t + hgt);
    const [bx, by] = css.convertToPdfPoint(l + w, t);
    const c = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay), color: sampleBg(canvas, out, l - 3, t + hgt / 2), png: makePatch(canvas, out, l, t, w, hgt) };
    stateFor(true).covers.push(c);
    coverBox(c);
    updatePending();
  };
  overlay.addEventListener("pointerup", finish);
  overlay.addEventListener("pointercancel", () => { drag?.el.remove(); drag = null; });
}

$("#app").replaceChildren(root);
renderShell();

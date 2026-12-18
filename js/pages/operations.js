import { h, $, fmtBytes, saveBlob, loadScript } from "../util.js";
import { movePage } from "../pageOps.js";
import { LIMITS, OCR_LANGS, OPS } from "../config.js";
import { initPage } from "../layout.js";
import { createJob, downloadJob, MAX_IMAGES } from "../jobs.js";
import { alertBox, select } from "../ui.js";
import { suggestTools } from "../tools.js";
import { limitsFor } from "../domain.js";
import { historySummary } from "../historyRules.js";
import { createImageRunner } from "../imageRunner.js";
import { putHandoff, takeHandoff } from "../handoff.js";
import { startEstimate } from "../estimate.js";
import { parseTarget } from "../targetSize.js";
import { uniqueName, summarizeBatch, limitFiles } from "../batch.js";

const user = await initPage({ access: "user" });
const limits = limitsFor(user.role);
const batchMax = (user.role === "user" ? LIMITS.free : LIMITS.vip).batch;
const exts = (op) => ALL[op].inputs.map((x) => "." + x);
// One engine, three pages: Convert (operations.html), Compress (compress.html) and OCR (ocr.html). The page says which operations it offers.
const PAGE_OPS = (document.querySelector('meta[name="sf-ops"]')?.content || "word_to_pdf,pdf_to_word,excel_to_pdf,pdf_to_jpg,pdf_to_png,jpg_to_pdf").split(",");
// PDF to JPG / PNG run in their own panel (imageRunner.js), so they are not server operations of their own here.
const VIRTUAL = { pdf_to_jpg: { label: "PDF to JPG", inputs: ["pdf"], fmt: "jpg" }, pdf_to_png: { label: "PDF to PNG", inputs: ["pdf"], fmt: "png" } };
const ALL = { ...OPS, ...VIRTUAL };
const visibleOps = PAGE_OPS.map((k) => [k, ALL[k]]).filter(([, v]) => v && !v.hidden);
const single = visibleOps.length === 1;
const PAGE_TEXT = { compress: ["Compress a file", "Make a PDF, Word or Excel file smaller. Pick a level or an exact size."], ocr: ["Scan to text (OCR)", "Make a scanned PDF searchable and copyable."] };
const DESCRIPTIONS = { compress: "Shrink PDF, Word or Excel files", word_to_pdf: "Turn .docx into a PDF", excel_to_pdf: "Turn .xlsx sheets into a PDF", jpg_to_pdf: "Turn JPG or PNG pictures into one PDF", pdf_to_word: "Get editable Word text from a PDF", pdf_to_jpg: "Turn PDF pages into JPG pictures", pdf_to_png: "Turn PDF pages into sharp PNG pictures", ocr: "Make scanned PDFs searchable" };

const TITLES = { compress: "Compress a file", word_to_pdf: "Word to PDF", excel_to_pdf: "Excel to PDF", jpg_to_pdf: "Pictures to PDF", pdf_to_word: "PDF to Word", pdf_to_jpg: "PDF to JPG", pdf_to_png: "PDF to PNG", ocr: "Scan to text (OCR)" };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const params = new URLSearchParams(location.search);
const validOp = (k) => visibleOps.some(([key]) => key === k);
const opSelect = select("op", Object.fromEntries(visibleOps.map(([k, v]) => [k, v.label])), visibleOps[0][0], sync);
opSelect.hidden = true;
opSelect.setAttribute("aria-hidden", "true");
const imageRunner = createImageRunner({ user, limits, limitBytes: limits.max_mb * 1048576 });
const tiles = h("div", { class: "op-tiles convert-tiles", role: "radiogroup", "aria-label": "Operation" }, visibleOps.map(([k, v]) =>
  h("button", { type: "button", class: "op-tile", "data-op": k, role: "radio", onclick: () => { opSelect.value = k; sync(); } }, h("strong", null, TITLES[k] || v.label.replace(/ \(.*\)/, "")), h("span", null, DESCRIPTIONS[k]))));
// Other tools that suit the chosen file. Shown after a file is picked, so nothing is hidden but nothing crowds the page.
const editLinks = h("div", { class: "edit-links", hidden: true });
function refreshMoreTools() {
  const f = picked[0];
  const own = new Set(visibleOps.map(([k]) => k));
  const list = f && picked.length === 1 ? suggestTools(f.name).filter((t) => !own.has(t.id)) : [];
  editLinks.hidden = !list.length;
  editLinks.replaceChildren(h("span", { class: "muted small" }, "Also works for this file:"), ...list.slice(0, 8).map((t) => h("a", { class: "chip", href: t.href }, `${t.icon} ${t.title}`)), h("a", { class: "chip", href: "tools.html" }, "All tools \u2192"));
}
const levelSelect = h("select", { id: "level", value: "medium" },
  h("option", { value: "low" }, "Low (best quality)"), h("option", { value: "medium" }, "Medium"), h("option", { value: "high" }, "High (smallest file)"));
const langSelect = select("lang", OCR_LANGS, "eng");
if (["low", "medium", "high"].includes(store.get("sf_level"))) levelSelect.value = store.get("sf_level");
if (store.get("sf_lang") in OCR_LANGS) langSelect.value = store.get("sf_lang");
levelSelect.addEventListener("change", () => store.set("sf_level", levelSelect.value));
const LEVEL_NAMES = { low: "Low", medium: "Medium", high: "High" };
const estRows = Object.fromEntries(Object.keys(LEVEL_NAMES).map((k) => [k, h("li", { "data-level": k }, h("span", null, LEVEL_NAMES[k]), h("span", { class: "est-val" }, "Estimating..."))]));
const estBox = h("div", { class: "est-box", hidden: true, "aria-live": "polite" },
  h("strong", null, "Estimated size"),
  h("ul", null, Object.values(estRows)),
  h("p", { class: "muted small" }, "Optional and approximate. You can press Start at any time."));
const markEstimateRow = () => Object.entries(estRows).forEach(([k, li]) => li.classList.toggle("on", k === levelSelect.value));
levelSelect.addEventListener("change", markEstimateRow);
langSelect.addEventListener("change", () => store.set("sf_lang", langSelect.value));
const targetInput = h("input", { id: "target", type: "text", inputmode: "text", placeholder: "e.g. 200 KB or 1.5 MB", autocomplete: "off", maxlength: "12" });
const targetBytes = () => parseTarget(targetInput.value) || 0;
const levelBox = h("div", null, h("label", { for: "level" }, "Compression level"), levelSelect, estBox,
  h("label", { for: "target", class: "target-label" }, "Or compress to an exact size (optional)"), targetInput,
  h("p", { class: "muted small" }, "Type a size such as 200 KB or 1.5 MB. SmartFile tries stronger settings until the file fits, starting from the level above. Leave empty for the normal level."));
const targetProblem = () => (opSelect.value === "compress" && targetInput.value.trim() && !parseTarget(targetInput.value) ? "Enter a size like 200 KB or 1.5 MB (at least 10 KB), or clear the field." : null);
const langBox = h("div", null, h("label", { for: "lang" }, "Document language"), langSelect,
  h("p", { class: "muted small" }, `Adds a searchable text layer to scanned PDFs. Max ${limits.ocr_pages} pages.`));
const fileLabel = h("label", { for: "file" });
const fileInput = h("input", { id: "file", type: "file", class: "visually-hidden" });
const dropTitle = h("strong", null, "Drop your file here");
const dropHint = h("span", { class: "muted small" }, "or click to browse");
const dropzone = h("label", { class: "dropzone", for: "file" }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), dropTitle, dropHint);
// JPG to PDF takes many pictures: they are kept in this list so they can be put in order before converting.
let images = [];
const imageBox = h("div", { class: "img-list-box" });
const isJpgMode = () => opSelect.value === "jpg_to_pdf";
const isJpg = (f) => /\.(jpe?g|png)$/i.test(f.name);
function addImages(fileList) {
  const picked = [...fileList];
  const good = picked.filter(isJpg);
  const room = MAX_IMAGES - images.length;
  images = [...images, ...good.slice(0, Math.max(0, room))];
  errorBox.replaceChildren();
  if (good.length < picked.length) errorBox.append(alertBox("error", `${picked.length - good.length} file(s) skipped: JPG / PNG to PDF accepts only .jpg, .jpeg or .png pictures.`));
  else if (good.length > room) errorBox.append(alertBox("error", `Only ${MAX_IMAGES} pictures fit in one PDF. ${good.length - room} were not added.`));
  renderImages();
}
function renderImages() {
  imageBox.querySelectorAll("img[data-url]").forEach((i) => URL.revokeObjectURL(i.dataset.url));
  imageBox.hidden = !isJpgMode() || !images.length;
  if (imageBox.hidden) return imageBox.replaceChildren();
  const total = images.reduce((n, f) => n + f.size, 0);
  const move = (i, to) => { images = movePage(images, i, to); renderImages(); };
  let dragFrom = null;
  const cards = images.map((f, i) => {
    const url = URL.createObjectURL(f);
    const btn = (label, glyph, fn, disabled) => h("button", { type: "button", class: "sec icon", title: label, "aria-label": label, disabled, onclick: fn }, glyph);
    return h("div", { class: "img-card", draggable: "true", title: f.name,
      ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(i)); },
      ondragover: (e) => { if (dragFrom !== null) { e.preventDefault(); e.currentTarget.classList.add("drop"); } },
      ondragleave: (e) => e.currentTarget.classList.remove("drop"),
      ondrop: (e) => { e.preventDefault(); e.stopPropagation(); if (dragFrom !== null) { const from = dragFrom; dragFrom = null; move(from, i); } } },
      h("div", { class: "img-thumb" }, h("img", { src: url, "data-url": url, alt: f.name, draggable: "false" })),
      h("div", { class: "page-no" }, `Page ${i + 1}`),
      h("div", { class: "muted small img-name" }, `${f.name} - ${fmtBytes(f.size)}`),
      h("div", { class: "page-tools" },
        btn("Move earlier", "\u25c0", () => move(i, i - 1), i === 0),
        btn("Move later", "\u25b6", () => move(i, i + 1), i === images.length - 1),
        btn("Remove picture", "\u2715", () => { images = images.filter((_, k) => k !== i); renderImages(); })));
  });
  imageBox.replaceChildren(
    h("div", { class: "organize-bar" },
      h("p", { class: "muted small" }, `${images.length} picture${images.length === 1 ? "" : "s"} - ${fmtBytes(total)}. Drag a picture, or use the arrows, to set the page order.`),
      h("button", { type: "button", class: "sec", onclick: () => { images = []; renderImages(); showPicked(); } }, "Clear all")),
    h("div", { class: "page-grid" }, cards));
}
// Files chosen for every operation except JPG to PDF. One file = the normal flow; several = batch mode.
let picked = [];
const batchBox = h("div", { class: "batch-box", hidden: true });
let batch = null; // { items, cancel, running }
function setPicked(list, { append = false } = {}) {
  if (batch?.running) return;
  const { files, dropped } = limitFiles(append ? picked : [], list, batchMax);
  picked = files;
  errorBox.replaceChildren();
  if (dropped) errorBox.append(alertBox("error", `Only ${batchMax} files can be processed at once on your plan. ${dropped} ${dropped === 1 ? "was" : "were"} not added.`));
  batch = null;
  showPicked();
  refreshEstimate();
}
const showPicked = () => {
  refreshEstimate();
  refreshMoreTools();
  if (isJpgMode()) {
    dropTitle.textContent = images.length ? `${images.length} picture${images.length === 1 ? "" : "s"} selected` : "Drop your pictures here";
    dropHint.textContent = images.length ? "click or drop to add more" : "or click to browse - you can select many";
    dropzone.classList.toggle("has-file", images.length > 0);
    batchBox.hidden = true;
    return;
  }
  const total = picked.reduce((n, f) => n + f.size, 0);
  dropTitle.textContent = picked.length > 1 ? `${picked.length} files selected` : picked[0] ? picked[0].name : "Drop your file here";
  dropHint.textContent = picked.length > 1 ? `${fmtBytes(total)} - click or drop to add more (up to ${batchMax})` : picked[0] ? `${fmtBytes(picked[0].size)} - click to choose another file, or select several at once` : `or click to browse - select up to ${batchMax} files to process them together`;
  dropzone.classList.toggle("has-file", picked.length > 0);
  button.textContent = picked.length > 1 ? `Start (${picked.length} files)` : "Start";
  renderBatch();
};
fileInput.addEventListener("change", () => {
  if (isJpgMode()) { addImages(fileInput.files); showPicked(); }
  else setPicked([...fileInput.files], { append: picked.length > 1 && !batch?.running });
  fileInput.value = "";
});
["dragenter", "dragover"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.remove("over"); }));
dropzone.addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  if (isJpgMode()) { addImages(e.dataTransfer.files); showPicked(); }
  else setPicked([...e.dataTransfer.files], { append: picked.length > 1 && !batch?.running });
});
const errorBox = h("div");
const resultBox = h("div");
const bar = h("progress", { max: 1, value: 0 });
const barLabel = h("p", { class: "muted small" });
const progressBox = h("div", { hidden: true }, bar, barLabel);
const button = h("button", { type: "submit" }, "Start");

function sync() {
  const op = opSelect.value;
  if (!single) store.set("sf_op", op);
  const virtual = op in VIRTUAL;
  form.hidden = virtual; imageRunner.el.hidden = !virtual;
  tiles.querySelectorAll(".op-tile").forEach((t) => t.setAttribute("aria-checked", String(t.dataset.op === op)));
  if (virtual) { imageRunner.setFormat(VIRTUAL[op].fmt); return; }
  levelBox.hidden = op !== "compress";
  langBox.hidden = op !== "ocr" && op !== "pdf_to_word";
  fileLabel.textContent = op === "jpg_to_pdf" ? `Accepted files: ${exts(op).join(", ")} - select as many as you like (up to ${MAX_IMAGES})` : `Accepted files: ${exts(op).join(", ")} - select up to ${batchMax} files to process them one after another`;
  fileInput.multiple = true;
  markEstimateRow();
  tiles.querySelectorAll(".op-tile").forEach((t) => t.setAttribute("aria-checked", String(t.dataset.op === op)));
  fileInput.accept = exts(op).join(",");
  showPicked();
  renderImages();
  refreshEstimate();
}

// ----- optional size estimate (Compress): runs in the background and never blocks Start -----
let est = null, estFile = null;
function stopEstimate(hide = true) { est?.cancel(); est = null; estFile = null; if (hide) estBox.hidden = true; }
function refreshEstimate() {
  const f = opSelect.value === "compress" && picked.length === 1 && !batch ? picked[0] : null;
  const ext = f ? f.name.split(".").pop().toLowerCase() : "";
  if (!f || !OPS.compress.inputs.includes(ext) || f.size > limits.max_mb * 1048576) return stopEstimate();
  if (estFile === f) return;
  stopEstimate(false);
  estFile = f;
  Object.values(estRows).forEach((li) => { li.querySelector(".est-val").textContent = "Estimating..."; li.classList.remove("done"); });
  estBox.hidden = false;
  markEstimateRow();
  est = startEstimate(f, {
    onLevel: (level, r) => { if (estFile !== f) return; const li = estRows[level]; li.querySelector(".est-val").textContent = r.label; li.classList.add("done"); },
    onFail: () => { if (estFile === f) estBox.hidden = true; },
  });
}

// ----- batch mode: several files, one after another -----
const STATUS_TEXT = { waiting: "Waiting", working: "Working...", done: "Done", failed: "Failed", skipped: "Not started" };
const cancelBtn = h("button", { type: "button", class: "sec", hidden: true, onclick: () => { if (batch?.running) { batch.cancel = true; cancelBtn.disabled = true; cancelBtn.textContent = "Stopping after this file..."; } } }, "Cancel batch");
function renderBatch() {
  const show = picked.length > 1 && !isJpgMode();
  batchBox.hidden = !show;
  if (!show) return batchBox.replaceChildren();
  const items = batch?.items || picked.map((file) => ({ file, status: "waiting", msg: "" }));
  const sum = batch ? summarizeBatch(items) : null;
  const finished = batch && !batch.running;
  batchBox.replaceChildren(
    h("div", { class: "organize-bar" },
      h("p", { class: "muted small" }, sum ? `${sum.text}.` : `${picked.length} files will be processed one after another.`),
      h("div", { class: "batch-actions" },
        cancelBtn,
        finished && sum.done ? h("button", { type: "button", id: "zip-all", onclick: downloadZip }, "Download all as ZIP") : null,
        !batch?.running ? h("button", { type: "button", class: "sec", onclick: () => { picked = []; batch = null; errorBox.replaceChildren(); resultBox.replaceChildren(); showPicked(); } }, "Clear all") : null)),
    h("ul", { class: "batch-list" }, items.map((it, i) => h("li", { class: `batch-item ${it.status}`, "data-status": it.status },
      h("span", { class: "batch-name", title: it.file.name }, it.file.name),
      h("span", { class: "muted small" }, fmtBytes(it.file.size)),
      h("span", { class: `badge-status ${it.status}` }, STATUS_TEXT[it.status]),
      h("span", { class: "muted small batch-msg" }, it.msg),
      it.status === "done" && it.job ? h("button", { type: "button", class: "link", onclick: () => downloadJob(user, it.job.id).then(({ blob, name }) => saveBlob(blob, name)).catch((e) => errorBox.replaceChildren(alertBox("error", e.message))) }, "Download")
        : !batch && picked.length > 1 ? h("button", { type: "button", class: "sec icon", title: "Remove", "aria-label": `Remove ${it.file.name}`, onclick: () => { picked = picked.filter((_, k) => k !== i); showPicked(); } }, "\u2715") : null))));
}

async function downloadZip() {
  const done = batch.items.filter((i) => i.status === "done" && i.job);
  errorBox.replaceChildren();
  const zipBtn = $("#zip-all");
  if (zipBtn) { zipBtn.disabled = true; zipBtn.textContent = "Preparing ZIP..."; }
  try {
    await loadScript("jszip.min.js");
    const zip = new JSZip(), used = new Set(), skipped = [];
    for (const it of done) {
      try { const { blob, name } = await downloadJob(user, it.job.id); zip.file(uniqueName(name, used), blob, { binary: true }); }
      catch { skipped.push(it.file.name); }
    }
    if (skipped.length === done.length) throw new Error("The results could not be downloaded. Try the individual Download buttons.");
    saveBlob(await zip.generateAsync({ type: "blob", compression: "STORE" }), `smartfile-${opSelect.value}-${new Date().toISOString().slice(0, 10)}.zip`);
    if (skipped.length) errorBox.append(alertBox("error", `${skipped.length} file(s) could not be added to the ZIP: ${skipped.join(", ")}.`));
  } catch (e) {
    errorBox.append(alertBox("error", e.message || "Could not create the ZIP."));
  } finally {
    if (zipBtn) { zipBtn.disabled = false; zipBtn.textContent = "Download all as ZIP"; }
  }
}

async function runBatch() {
  const op = opSelect.value, n = picked.length;
  batch = { items: picked.map((file) => ({ file, status: "waiting", msg: "" })), cancel: false, running: true };
  cancelBtn.hidden = false; cancelBtn.disabled = false; cancelBtn.textContent = "Cancel batch";
  setBusy(true);
  renderBatch();
  for (let i = 0; i < n; i++) {
    const it = batch.items[i];
    if (batch.cancel) { batch.items.slice(i).forEach((x) => { x.status = "skipped"; }); break; }
    it.status = "working"; renderBatch();
    try {
      const out = await createJob(user, it.file, op, { level: levelSelect.value, lang: langSelect.value, targetBytes: opSelect.value === "compress" ? targetBytes() : 0 }, ({ label, fraction }) => { bar.value = fraction; barLabel.textContent = `File ${i + 1} of ${n}: ${label}`; });
      if (out.error) { it.status = "failed"; it.msg = out.error; } else { it.status = "done"; it.job = out.job; it.msg = out.message; }
    } catch (err) { it.status = "failed"; it.msg = err.message || "Failed"; }
    renderBatch();
  }
  batch.running = false; cancelBtn.hidden = true;
  setBusy(false);
  renderBatch();
}

function setBusy(busy) {
  button.disabled = busy;
  button.textContent = busy ? "Processing... please wait" : picked.length > 1 && !isJpgMode() ? `Start (${picked.length} files)` : "Start";
  progressBox.hidden = !busy;
  bar.value = 0;
  barLabel.textContent = "";
}

function showResult({ job, message }, ctx = {}) {
  const ok = job.status === "completed";
  const saved = ok && job.output_size !== null && job.input_size > 0 && job.output_size < job.input_size ? Math.round((1 - job.output_size / job.input_size) * 100) : null;
  const fetchResult = () => downloadJob(user, job.id);
  // Hand the finished file to the next tool inside the browser.
  const next = async (href) => {
    try { const { blob, name } = await fetchResult(); await putHandoff(new File([blob], name, { type: blob.type || "application/pdf" })); location.href = href; }
    catch (e) { errorBox.replaceChildren(alertBox("error", e.message || "Could not open the file.")); }
  };
  resultBox.replaceChildren(h("div", { class: "card result-card" },
    h("div", { class: "result-top" },
      saved !== null ? h("div", { class: "saved-badge", "aria-label": `${saved}% smaller` }, h("strong", null, `${saved}%`), h("span", null, "smaller")) : null,
      h("div", null, h("h3", null, ok ? "Done!" : "Result"),
        h("p", { class: "result-sizes" }, `${job.file_name}: ${fmtBytes(job.input_size)}`, job.output_size !== null ? ` \u2192 ${fmtBytes(job.output_size)}` : ""))),
    ok ? [
      alertBox("success", message),
      h("p", { class: "muted small history-note" }, historySummary(limits)),
      h("div", { class: "result-actions" },
        h("button", { type: "button", onclick: () => fetchResult().then(({ blob, name }) => saveBlob(blob, name)).catch((e) => errorBox.replaceChildren(alertBox("error", e.message))) }, "Download"),
        h("a", { href: "history.html" }, "View history")),
      ctx.pdfOut ? h("div", { class: "next-steps" }, h("span", { class: "muted small" }, "What next?"),
        h("button", { type: "button", class: "chip", onclick: () => next("editor.html?file=1&tab=edit&tool=text") }, "\u270e Edit this PDF"),
        h("button", { type: "button", class: "chip", onclick: () => next("editor.html?file=1&tab=organize") }, "\u2637 Organize pages"),
        ctx.op !== "ocr" ? h("button", { type: "button", class: "chip", onclick: () => next("ocr.html?file=1") }, "Aa Make it searchable (OCR)") : null,
        ctx.op !== "compress" ? h("button", { type: "button", class: "chip", onclick: () => next("compress.html?file=1") }, "\u21e9 Compress it") : null) : null,
    ] : null));
}

async function submit(e) {
  e.preventDefault();
  if (batch?.running) return;
  const file = isJpgMode() ? images : picked[0];
  errorBox.replaceChildren();
  resultBox.replaceChildren();
  if (isJpgMode() ? !images.length : !file) return errorBox.append(alertBox("error", isJpgMode() ? "Choose at least one picture first." : "Choose a file first."));
  stopEstimate(); // never compete with the real work
  const tp = targetProblem(); if (tp) { errorBox.replaceChildren(alertBox("error", tp)); return; }
  if (!isJpgMode() && picked.length > 1) return runBatch();
  setBusy(true);
  const op = opSelect.value, ext = (isJpgMode() ? "jpg" : file.name.split(".").pop()).toLowerCase();
  const ctx = { op, pdfOut: ["word_to_pdf", "excel_to_pdf", "jpg_to_pdf", "ocr"].includes(op) || (op === "compress" && ext === "pdf") };
  let outcome = null, error = "";
  try {
    outcome = await createJob(user, file, opSelect.value, { level: levelSelect.value, lang: langSelect.value, targetBytes: opSelect.value === "compress" ? targetBytes() : 0 }, ({ label, fraction }) => {
      bar.value = fraction;
      barLabel.textContent = label;
    });
    error = outcome.error || "";
  } catch (err) {
    error = err.message;
  }
  setBusy(false);
  errorBox.replaceChildren(alertBox("error", error));
  if (outcome) showResult(outcome, ctx);
  if (outcome && !outcome.error) { fileInput.value = ""; picked = []; images = []; renderImages(); showPicked(); }
}

const form = h("form", { onsubmit: submit },
  opSelect,
  fileLabel, dropzone, fileInput, imageBox, batchBox, editLinks,
  levelBox, langBox,
  h("p", { class: "muted small" }, `Max ${limits.max_mb} MB.`),
  errorBox, progressBox,
  h("p", null, button));
$("#app").replaceChildren(h("div", { class: single ? "card wide" : "convert-page" },
  h("h2", null, single ? PAGE_TEXT[visibleOps[0][0]][0] : "Convert files"),
  h("p", { class: "muted" }, single ? PAGE_TEXT[visibleOps[0][0]][1] : "Pick a conversion, then drop your file. Processing happens in your browser."),
  single ? null : tiles, form, imageRunner.el, resultBox));
opSelect.value = validOp(params.get("op")) ? params.get("op") : validOp(store.get("sf_op")) ? store.get("sf_op") : visibleOps[0][0];
sync();
// A file passed from the home page or from a finished result.
if (params.get("file")) {
  const passed = await takeHandoff();
  history.replaceState(null, "", location.pathname + (params.get("op") ? `?op=${encodeURIComponent(params.get("op"))}` : ""));
  if (passed) {
    let handedOk = true;
    const ext = passed.name.split(".").pop().toLowerCase();
    if (!ALL[opSelect.value].inputs.includes(ext)) { const match = visibleOps.find(([, v]) => v.inputs.includes(ext)); if (match) { opSelect.value = match[0]; sync(); } else { errorBox.replaceChildren(alertBox("error", `"${passed.name}" cannot be used here. Accepted: ${exts(opSelect.value).join(", ")}.`)); handedOk = false; } }
    if (handedOk && opSelect.value in VIRTUAL) imageRunner.pick(passed);
    else if (handedOk) {
      if (isJpgMode()) addImages([passed]);
      else setPicked([passed]);
      showPicked();
    }
  }
}

import { h, $, fmtBytes, saveBlob } from "../util.js";
import { LIMITS } from "../config.js";
import { initPage } from "../layout.js";
import { limitsFor } from "../domain.js";
import { historySummary } from "../historyRules.js";
import { alertBox, select } from "../ui.js";
import { TOOLS } from "../tools.js";
import { takeHandoff } from "../handoff.js";
import { recordResult } from "../jobs.js";
import { validateFile, openPdf, renderPage } from "../processing.js";
import { splitPdf, pdfToImages, extractImages, cropPdf, addPageNumbers, comparePdfs, compareReport, makeZip } from "../pdfExtra.js";
import { cleanStem, NUMBER_FORMATS, NUMBER_POSITIONS } from "../pdfLogic.js";
import { pageGrid, stepper } from "../pageGrid.js";

const user = await initPage({ access: "user" });
const limits = limitsFor(user.role);
const limitBytes = (user.role === "user" ? LIMITS.free : LIMITS.vip).maxMb * 1048576;
const list = TOOLS.filter((t) => t.href.startsWith("tool.html"));
const params = new URLSearchParams(location.search);
if (["pdf_to_jpg", "pdf_to_png"].includes(params.get("tool"))) location.replace(`operations.html?op=${params.get("tool")}`);
let tool = list.some((t) => t.id === params.get("tool")) ? params.get("tool") : "split";
let fileA = null, fileB = null, docA = null, pagesA = 0, opts = {}, busy = false;

const tiles = h("div", { class: "op-tiles" });
const info = h("p", { class: "muted" });
const errorBox = h("div"), resultBox = h("div"), optionBox = h("div", { class: "card tool-options" }), progressBox = h("p", { class: "muted small", hidden: true });
const input = (id, label) => h("input", { id, type: "file", accept: ".pdf", class: "visually-hidden" });
const dropFor = (id, title, onFile) => {
  const inp = input(id), name = h("strong", null, title), hint = h("span", { class: "muted small" }, "or click to browse");
  const box = h("label", { class: "dropzone", for: id }, h("span", { class: "drop-icon", "aria-hidden": "true" }, "\u2191"), name, hint);
  const set = (f) => { onFile(f); };
  inp.addEventListener("change", () => inp.files[0] && set(inp.files[0]));
  box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("over"); });
  box.addEventListener("dragleave", () => box.classList.remove("over"));
  box.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("over"); if (e.dataTransfer.files[0]) set(e.dataTransfer.files[0]); });
  box.update = (f) => { name.textContent = f ? f.name : title; hint.textContent = f ? fmtBytes(f.size) : "or click to browse"; box.classList.toggle("has-file", !!f); };
  return { box, inp };
};
const dropA = dropFor("fileA", "Drop your PDF here", (f) => pick("A", f));
const dropB = dropFor("fileB", "Drop the second PDF here", (f) => pick("B", f));
dropB.box.hidden = true;

async function pick(which, f) {
  errorBox.replaceChildren(); resultBox.replaceChildren();
  try {
    if (!/\.pdf$/i.test(f.name)) throw new Error("Please choose a PDF file.");
    await validateFile(f, "pdf", limitBytes);
    const doc = await openPdf(f);
    if (which === "A") { fileA = f; docA = doc; pagesA = doc.numPages; dropA.box.update(f); }
    else { fileB = f; dropB.box.update(f); }
  } catch (e) {
    errorBox.replaceChildren(alertBox("error", e.message + (/too large/.test(e.message) && user.role === "user" ? ` VIP allows ${LIMITS.vip.maxMb} MB.` : "")));
    return;
  }
  buildOptions();
}

const field = (label, control, hint) => h("div", { class: "tool-field" }, h("label", null, label, control), hint ? h("span", { class: "muted small" }, hint) : null);
const num = (value, min, max, id) => h("input", { type: "number", id, value, min, max });
const text = (id, ph, value = "") => h("input", { type: "text", id, placeholder: ph, value });
const radios = (name, choices, value, onchange) => h("div", { class: "tool-radios" }, Object.entries(choices).map(([k, v]) => h("label", { class: "tool-radio" }, h("input", { type: "radio", name, value: k, checked: k === value, onchange: () => onchange(k) }), v)));
const pageHint = () => (pagesA ? `This PDF has ${pagesA} page${pagesA === 1 ? "" : "s"}.` : "Choose a PDF first.");

// ---- crop preview with a draggable box ----
async function cropPreview(host, state) {
  host.replaceChildren(h("p", { class: "muted small" }, "Loading preview..."));
  const doc = await openPdf(fileA), n = Math.min(pagesA, Math.max(1, state.page));
  const { canvas } = await renderPage(await doc.getPage(n), 110);
  canvas.style.maxWidth = "100%"; canvas.style.display = "block";
  const sel = h("div", { class: "crop-sel", hidden: true }), wrap = h("div", { class: "crop-wrap" }, canvas, sel);
  const show = () => { const f = state.frac; sel.hidden = !f; if (f) Object.assign(sel.style, { left: f.x * 100 + "%", top: f.y * 100 + "%", width: f.w * 100 + "%", height: f.h * 100 + "%" }); };
  let start = null;
  const pt = (e) => { const r = canvas.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) }; };
  wrap.addEventListener("pointerdown", (e) => { start = pt(e); wrap.setPointerCapture(e.pointerId); state.frac = { x: start.x, y: start.y, w: 0, h: 0 }; show(); });
  wrap.addEventListener("pointermove", (e) => { if (!start) return; const p = pt(e); state.frac = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; show(); });
  wrap.addEventListener("pointerup", () => { start = null; state.onDraw?.(); });
  host.replaceChildren(h("p", { class: "muted small" }, "Drag on the page to draw the area you want to keep."), wrap);
  show();
}

const radiosWithGrid = (name, choices, value, o, key, grid) => {
  const sync = () => { grid.el.hidden = o[key] !== "selected"; };
  sync();
  return [radios(name, choices, value, (k) => { o[key] = k; sync(); }), grid.el];
};

function buildOptions() {
  optionBox.replaceChildren();
  const t = list.find((x) => x.id === tool);
  info.textContent = t.text;
  dropB.box.hidden = tool !== "compare";
  if (tool !== "compare") fileB = null;
  if (!fileA) { optionBox.append(h("p", { class: "muted" }, "Choose a PDF to see the options.")); return; }
  const o = (opts = {});
  if (tool === "split") {
    o.grid = pageGrid({ doc: docA, mode: "split" });
    optionBox.append(h("p", { class: "tool-help" }, h("b", null, "1."), " Click the scissors between two pages to cut there. ", h("b", null, "2."), " Each colour becomes its own PDF. ", h("b", null, "3."), " Press Split."), o.grid.el);
  } else if (tool === "extract_pages") {
    o.grid = pageGrid({ doc: docA, mode: "select", initial: "none" });
    optionBox.append(h("p", { class: "tool-help" }, "Click the pages you want to keep. They are saved together in one new PDF. Tip: hold Shift to select a whole stretch."), o.grid.el);
  } else if (tool === "pdf_to_jpg" || tool === "pdf_to_png") {
    const jpg = tool === "pdf_to_jpg"; o.dpi = 150; o.quality = 0.9;
    o.grid = pageGrid({ doc: docA, mode: "select", initial: "all" });
    const dpi = select("im-dpi", { 72: "Small (72 dpi, for screens)", 110: "Medium (110 dpi)", 150: "Good (150 dpi)", 200: "High (200 dpi)", 300: "Print (300 dpi)" }, "150", () => { o.dpi = Number(dpi.value); });
    optionBox.append(h("p", { class: "tool-help" }, "Click the pages you want as pictures (all are selected to start)."), o.grid.el, field("Picture quality", dpi));
    if (jpg) { const q = select("im-q", { 0.6: "Smaller file (60%)", 0.8: "Balanced (80%)", 0.9: "High (90%)", 1: "Best (100%)" }, "0.9", () => { o.quality = Number(q.value); }); optionBox.append(field("JPG quality", q)); }
  } else if (tool === "extract_images") {
    optionBox.append(h("p", { class: "muted" }, "Every picture inside the PDF is saved into a ZIP. JPEG pictures are copied exactly as they are (no quality loss). Other pictures are saved as PNG."));
  } else if (tool === "crop") {
    // Three ways: one box for every page, one box for the pages you pick, or a different box on each page you set.
    o.page = 1; o.frac = null; o.apply = "all"; o.boxes = {};
    o.grid = pageGrid({ doc: docA, mode: "select", initial: "none" });
    const host = h("div", { class: "crop-host" }), badges = h("div", { class: "crop-badges", hidden: true });
    const showBadges = () => {
      const pages = Object.keys(o.boxes).map(Number).sort((a, b) => a - b);
      badges.replaceChildren(h("span", { class: "muted small" }, pages.length ? "Pages with their own box:" : "Draw a box, then go to the next page. Each page you draw on keeps its own box."),
        ...pages.map((p) => h("span", { class: "crop-badge" }, `Page ${p + 1} \u2713`, h("button", { type: "button", "aria-label": `Remove the box on page ${p + 1}`, onclick: () => { delete o.boxes[p]; if (o.page - 1 === p) { o.frac = null; } cropPreview(host, o); showBadges(); } }, "\u2715"))));
    };
    o.onDraw = () => { if (o.apply === "each" && o.frac && o.frac.w >= 0.01 && o.frac.h >= 0.01) { o.boxes[o.page - 1] = { ...o.frac }; showBadges(); } };
    const pg = stepper({ value: 1, min: 1, max: pagesA, label: "Showing page", onChange: (v) => { o.page = v; if (o.apply === "each") o.frac = o.boxes[v - 1] ? { ...o.boxes[v - 1] } : null; cropPreview(host, o); } });
    const modeSync = () => { o.grid.el.hidden = o.apply !== "pick"; badges.hidden = o.apply !== "each"; if (o.apply === "each") { o.frac = o.boxes[o.page - 1] ? { ...o.boxes[o.page - 1] } : (o.frac && !Object.keys(o.boxes).length ? o.frac : null); o.onDraw(); showBadges(); } cropPreview(host, o); };
    optionBox.append(h("p", { class: "tool-help" }, h("b", null, "1."), " Choose how to crop. ", h("b", null, "2."), " Drag a box on the page to keep that area. ", h("b", null, "3."), " Press Go."),
      radios("cr-apply", { all: "Same box on all pages", pick: "Same box on pages I pick", each: "A different box on each page" }, "all", (k) => { o.apply = k; modeSync(); }),
      h("div", { class: "tool-field" }, h("label", null, "Showing page ", pg)), badges, host, o.grid.el);
    o.grid.el.hidden = true;
    cropPreview(host, o);
  } else if (tool === "numbers") {
    Object.assign(o, { fmt: "n", pos: "bottom-center", start: 1, size: 11, skipFirst: false, scope: "all" });
    o.grid = pageGrid({ doc: docA, mode: "select", initial: "all" });
    const fmt = select("pn-fmt", NUMBER_FORMATS, "n", () => { o.fmt = fmt.value; }), pos = select("pn-pos", Object.fromEntries(NUMBER_POSITIONS.map((p) => [p, p.replace("-", " ")])), "bottom-center", () => { o.pos = pos.value; });
    const start = stepper({ value: 1, min: 0, max: 9999, label: "Start number", onChange: (v) => { o.start = v; } }), size = stepper({ value: 11, min: 6, max: 48, label: "Font size", onChange: (v) => { o.size = v; } });
    const skip = h("input", { type: "checkbox", id: "pn-skip" }); skip.addEventListener("change", () => { o.skipFirst = skip.checked; });
    optionBox.append(field("Where on the page", pos), field("How it looks", fmt), h("div", { class: "tool-field" }, h("label", null, "Number of the first page ", start)), h("div", { class: "tool-field" }, h("label", null, "Text size ", size)),
      h("label", { class: "tool-radio" }, skip, "Don't number the first page (cover)"),
      ...radiosWithGrid("pn-scope", { all: "Number all pages", selected: "Only the pages I pick..." }, "all", o, "scope", o.grid));
  } else if (tool === "compare") {
    optionBox.append(h("p", { class: "muted" }, fileB ? "Ready. The original is A (left), the new version is B (right)." : "Add the second PDF (version B) in the box above."));
  }
}

const bad = (m) => { throw new Error(m); };
async function run() {
  if (busy) return;
  errorBox.replaceChildren(); resultBox.replaceChildren();
  if (!fileA) return errorBox.replaceChildren(alertBox("error", "Choose a PDF first."));
  if (tool === "compare" && !fileB) return errorBox.replaceChildren(alertBox("error", "Choose the second PDF to compare."));
  busy = true; runBtn.disabled = true; progressBox.hidden = false;
  const progress = (s) => { progressBox.textContent = `${s.label || "Working"}${s.fraction != null ? ` - ${Math.round(s.fraction * 100)}%` : ""}`; };
  const stem = cleanStem(fileA.name);
  try {
    let files = [], op, note = "", options = {}, single = null, extra = null;
    const chosen = () => { const p = opts.grid.selected(); if (!p.length) bad("Click at least one page first."); return p; };
    if (tool === "split") {
      const plan = { files: opts.grid.plan() };
      if (plan.files.length < 2) bad("Click the scissors between two pages to choose where to cut.");
      files = await splitPdf(fileA, plan, stem, progress); op = "split_pdf";
      options = { mode: "cuts", files: files.length }; note = `Created ${files.length} PDFs.`;
    } else if (tool === "extract_pages") {
      const pages = chosen();
      files = await splitPdf(fileA, { files: [{ label: "selected-pages", pages }] }, stem, progress); op = "split_pdf";
      options = { mode: "extract", pages: pages.length }; note = `Kept ${pages.length} page${pages.length === 1 ? "" : "s"}.`;
    } else if (tool === "pdf_to_jpg" || tool === "pdf_to_png") {
      const pages = chosen(), fmt = tool === "pdf_to_jpg" ? "jpg" : "png";
      files = await pdfToImages(fileA, pages, { fmt, dpi: opts.dpi, quality: opts.quality }, stem, progress); op = "pdf_to_image";
      options = { format: fmt, dpi: opts.dpi, pages: files.length }; note = `Created ${files.length} ${fmt.toUpperCase()} picture${files.length === 1 ? "" : "s"}.`;
    } else if (tool === "extract_images") {
      const r = await extractImages(fileA, stem, progress); op = "extract_images";
      if (!r.files.length) bad(r.found ? "The pictures in this PDF use a format that cannot be extracted." : "No pictures were found in this PDF.");
      files = r.files; options = { images: files.length };
      note = `Extracted ${files.length} picture${files.length === 1 ? "" : "s"}.` + (r.skipped ? ` ${r.skipped} could not be extracted (unsupported format).` : "");
    } else if (tool === "crop") {
      const big = (f) => f && f.w >= 0.01 && f.h >= 0.01;
      let jobs;
      if (opts.apply === "each") {
        jobs = Object.entries(opts.boxes).filter(([, f]) => big(f)).map(([p, frac]) => ({ page: Number(p), frac })).sort((a, b) => a.page - b.page);
        if (!jobs.length) bad("Drag a box on at least one page first.");
      } else {
        if (!big(opts.frac)) bad("Drag a box on the page first.");
        const pages = opts.apply === "all" ? Array.from({ length: pagesA }, (_, i) => i) : chosen();
        jobs = pages.map((page) => ({ page, frac: opts.frac }));
      }
      single = { blob: await cropPdf(fileA, jobs, progress), name: `${stem}-cropped.pdf` }; op = "crop_pdf"; options = { pages: jobs.length };
      note = `Cropped ${jobs.length} page${jobs.length === 1 ? "" : "s"}${jobs.length < pagesA ? `; the other ${pagesA - jobs.length} stay as they are` : ""}.`;
    } else if (tool === "numbers") {
      const only = opts.scope === "selected" ? chosen() : null;
      if (!(opts.size >= 6) || !Number.isFinite(opts.start)) bad("Check the start number and text size.");
      const r = await addPageNumbers(fileA, { ...opts, only }, progress);
      single = { blob: r.blob, name: `${stem}-numbered.pdf` }; op = "page_numbers"; options = { format: opts.fmt, position: opts.pos }; note = `Numbered ${r.count} page${r.count === 1 ? "" : "s"}.`;
    } else if (tool === "compare") {
      const r = await comparePdfs(fileA, fileB, progress);
      const changed = r.rows.filter((x) => x.status !== "same");
      single = { blob: await compareReport(r.rows, fileA.name, fileB.name), name: `${stem}-comparison.pdf` }; op = "compare_pdf"; options = { changed: changed.length, pages: r.rows.length };
      note = changed.length ? `${changed.length} of ${r.rows.length} pages differ.` : "The two PDFs look identical.";
      extra = renderCompare(r);
    }
    let blob, name, ext;
    if (single) { blob = single.blob; name = single.name; ext = "pdf"; }
    else if (files.length === 1 && op !== "pdf_to_image" && op !== "extract_images") { blob = files[0].blob; name = files[0].name; ext = "pdf"; }
    else if (files.length === 1) { blob = files[0].blob; name = files[0].name; ext = name.split(".").pop(); }
    else { blob = await makeZip(files); name = `${stem}-${op === "split_pdf" ? "split" : op === "pdf_to_image" ? "pages" : "images"}.zip`; ext = "zip"; }
    if (tool !== "compare") saveBlob(blob, name);
    const kind = tool === "compare" ? "success" : "success";
    resultBox.replaceChildren(alertBox(kind, note), tool === "compare" ? h("button", { type: "button", onclick: () => saveBlob(blob, name) }, "Download report (PDF)") : h("button", { type: "button", class: "sec", onclick: () => saveBlob(blob, name) }, `Download again (${fmtBytes(blob.size)})`), extra);
    try { await recordResult(user, fileA, op, blob, { download_name: name, output_format: ext, options }); resultBox.append(h("p", { class: "muted small history-note" }, historySummary(limits))); }
    catch (e) { resultBox.append(alertBox("info", e.message)); }
  } catch (e) {
    errorBox.replaceChildren(alertBox("error", e.message || "Something went wrong."));
  } finally { busy = false; runBtn.disabled = false; progressBox.hidden = true; }
}

function renderCompare({ rows, pagesA: a, pagesB: b }) {
  const changed = rows.filter((r) => r.status !== "same");
  const label = { changed: "Changed", added: "Only in B", removed: "Only in A" };
  const textView = (d) => h("p", { class: "cmp-text" }, d.ops.map((o) => h(o.type === "add" ? "ins" : o.type === "del" ? "del" : "span", null, o.text + " ")));
  return h("div", { class: "cmp" },
    h("p", { class: "muted small" }, `A has ${a} page${a === 1 ? "" : "s"}, B has ${b}.`),
    h("div", { class: "cmp-strip" }, rows.map((r) => h("a", { class: `cmp-chip ${r.status}`, href: `#cmp-${r.page}`, title: label[r.status] || "Same" }, r.page))),
    changed.map((r) => h("section", { class: "card cmp-page", id: `cmp-${r.page}` },
      h("h3", null, `Page ${r.page} - ${label[r.status]}`, r.text.same ? null : h("span", { class: "muted small" }, `  +${r.text.added} / -${r.text.removed} words`)),
      r.urls ? h("div", { class: "cmp-imgs" }, [["A", r.urls.a], ["Difference", r.urls.diff], ["B", r.urls.b]].map(([t, u]) => h("figure", null, h("img", { src: u, alt: `${t}, page ${r.page}` }), h("figcaption", { class: "muted small" }, t)))) : null,
      r.text.same ? null : textView(r.text))));
}

const runBtn = h("button", { type: "button", class: "run-btn", onclick: run }, "Go");
function selectTool(id) {
  tool = id; opts = {}; resultBox.replaceChildren(); errorBox.replaceChildren();
  history.replaceState(null, "", `?tool=${id}`);
  tiles.querySelectorAll(".op-tile").forEach((t) => t.setAttribute("aria-checked", String(t.dataset.tool === id)));
  buildOptions();
}
list.forEach((t) => tiles.append(h("button", { type: "button", class: "sec op-tile", role: "radio", "data-tool": t.id, "aria-checked": String(t.id === tool), onclick: () => selectTool(t.id) }, t.title, h("span", null, t.text))));

$("#app").append(h("section", { class: "page-head" }, h("h1", null, "PDF Tools"), h("p", { class: "muted" }, "Split, extract, crop, number and compare PDFs. Files stay in your browser; results are saved to History.")),
  tiles, info, dropA.box, dropA.inp, dropB.box, dropB.inp, errorBox, optionBox, h("p", null, runBtn), progressBox, resultBox);
buildOptions();
if (params.get("file")) {
  const passed = await takeHandoff();
  history.replaceState(null, "", `?tool=${tool}`);
  if (passed && /\.pdf$/i.test(passed.name)) await pick("A", passed);
}

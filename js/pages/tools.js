import { h, $, fmtBytes, saveBlob } from "../util.js";
import { LIMITS } from "../config.js";
import { initPage } from "../layout.js";
import { me } from "../auth.js";
import { alertBox, select } from "../ui.js";
import { TOOLS } from "../tools.js";
import { takeHandoff } from "../handoff.js";
import { recordResult } from "../jobs.js";
import { validateFile, openPdf, renderPage } from "../processing.js";
import { splitPdf, pdfToImages, extractImages, cropPdf, addPageNumbers, comparePdfs, compareReport, makeZip } from "../pdfExtra.js";
import { splitPlan, pickPages, cleanStem, NUMBER_FORMATS, NUMBER_POSITIONS } from "../pdfLogic.js";

const user = await initPage({ access: "user" });
const { limits } = await me(user);
const limitBytes = (user.role === "user" ? LIMITS.free : LIMITS.vip).maxMb * 1048576;
const list = TOOLS.filter((t) => t.href.startsWith("tools.html"));
const params = new URLSearchParams(location.search);
let tool = list.some((t) => t.id === params.get("tool")) ? params.get("tool") : "split";
let fileA = null, fileB = null, pagesA = 0, opts = {}, busy = false;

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
    if (which === "A") { fileA = f; pagesA = doc.numPages; dropA.box.update(f); }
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
  wrap.addEventListener("pointerup", () => { start = null; });
  host.replaceChildren(h("p", { class: "muted small" }, "Drag on the page to draw the area you want to keep."), wrap);
  show();
}

function buildOptions() {
  optionBox.replaceChildren();
  const t = list.find((x) => x.id === tool);
  info.textContent = t.text;
  dropB.box.hidden = tool !== "compare";
  if (tool !== "compare") fileB = null;
  if (!fileA) { optionBox.append(h("p", { class: "muted" }, "Choose a PDF to see the options.")); return; }
  const o = (opts = {});
  if (tool === "split") {
    o.mode = "ranges"; o.text = ""; o.every = 5;
    const ranges = text("sp-ranges", "1-5, 6-10, 11-20"), every = num(5, 1, 500, "sp-every");
    ranges.addEventListener("input", () => { o.text = ranges.value; }); every.addEventListener("input", () => { o.every = every.value; });
    const rows = { ranges: field("Page ranges, separated by commas", ranges, `One file per range. ${pageHint()}`), every: field("Pages in each file", every), each: h("p", { class: "muted small" }, "Every page becomes its own PDF.") };
    const sync = () => Object.entries(rows).forEach(([k, el]) => { el.hidden = k !== o.mode; });
    optionBox.append(radios("sp-mode", { ranges: "By page ranges", every: "Every N pages", each: "One file per page" }, o.mode, (k) => { o.mode = k; sync(); }), ...Object.values(rows)); sync();
  } else if (tool === "extract_pages") {
    o.text = "";
    const r = text("ex-pages", "1-3, 7, 10-", ""); r.addEventListener("input", () => { o.text = r.value; });
    optionBox.append(field("Pages to keep", r, `They go into one new PDF, in the order you type them. ${pageHint()}`));
  } else if (tool === "pdf_to_jpg" || tool === "pdf_to_png") {
    const jpg = tool === "pdf_to_jpg"; o.text = ""; o.dpi = 150; o.quality = 0.9;
    const r = text("im-pages", "All pages (or e.g. 1-3, 8)"), dpi = select("im-dpi", { 72: "72 dpi (small, for screens)", 110: "110 dpi", 150: "150 dpi (good)", 200: "200 dpi", 300: "300 dpi (print)" }, "150", () => { o.dpi = Number(dpi.value); });
    r.addEventListener("input", () => { o.text = r.value; });
    optionBox.append(field("Pages", r, `Leave empty for all pages. ${pageHint()}`), field("Resolution", dpi));
    if (jpg) { const q = select("im-q", { 0.6: "Smaller file (60%)", 0.8: "Balanced (80%)", 0.9: "High (90%)", 1: "Best (100%)" }, "0.9", () => { o.quality = Number(q.value); }); optionBox.append(field("JPG quality", q)); }
  } else if (tool === "extract_images") {
    optionBox.append(h("p", { class: "muted" }, "Every picture inside the PDF is saved into a ZIP. JPEG pictures are copied exactly as they are (no quality loss). Other pictures are saved as PNG."));
  } else if (tool === "crop") {
    o.page = 1; o.frac = null; o.apply = "all"; o.text = "";
    const host = h("div", { class: "crop-host" }), pg = num(1, 1, pagesA, "cr-page"), rng = text("cr-range", "e.g. 1-3, 5"); rng.hidden = true;
    pg.addEventListener("change", () => { o.page = Number(pg.value) || 1; o.frac = null; cropPreview(host, o); });
    rng.addEventListener("input", () => { o.text = rng.value; });
    optionBox.append(field("Preview page", pg), host, radios("cr-apply", { all: "All pages", one: "Only the preview page", range: "A page range" }, "all", (k) => { o.apply = k; rng.hidden = k !== "range"; }), rng);
    cropPreview(host, o);
  } else if (tool === "numbers") {
    Object.assign(o, { fmt: "n", pos: "bottom-center", start: 1, size: 11, skipFirst: false, text: "" });
    const fmt = select("pn-fmt", NUMBER_FORMATS, "n", () => { o.fmt = fmt.value; }), pos = select("pn-pos", Object.fromEntries(NUMBER_POSITIONS.map((p) => [p, p.replace("-", " ")])), "bottom-center", () => { o.pos = pos.value; });
    const start = num(1, 0, 9999, "pn-start"), size = num(11, 6, 48, "pn-size"), skip = h("input", { type: "checkbox", id: "pn-skip" }), r = text("pn-range", "All pages (or e.g. 2-10)");
    start.addEventListener("input", () => { o.start = Number(start.value); }); size.addEventListener("input", () => { o.size = Number(size.value); });
    skip.addEventListener("change", () => { o.skipFirst = skip.checked; }); r.addEventListener("input", () => { o.text = r.value; });
    optionBox.append(field("Position", pos), field("Format", fmt), field("Start number (number of page 1)", start), field("Font size", size), field("Pages to number", r, pageHint()), h("label", { class: "tool-radio" }, skip, "Skip the first page (cover)"));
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
    if (tool === "split" || tool === "extract_pages") {
      const plan = splitPlan(tool === "split" ? opts.mode : "extract", pagesA, { text: opts.text, every: opts.every });
      if (plan.error) bad(plan.error);
      files = await splitPdf(fileA, plan, stem, progress); op = "split_pdf";
      options = { mode: tool === "split" ? opts.mode : "extract", files: files.length };
      note = `Created ${files.length} PDF${files.length === 1 ? "" : "s"}.`;
    } else if (tool === "pdf_to_jpg" || tool === "pdf_to_png") {
      const sel = pickPages(opts.text, pagesA); if (sel.error) bad(sel.error);
      const fmt = tool === "pdf_to_jpg" ? "jpg" : "png";
      files = await pdfToImages(fileA, sel.pages, { fmt, dpi: opts.dpi, quality: opts.quality }, stem, progress); op = "pdf_to_image";
      options = { format: fmt, dpi: opts.dpi, pages: files.length }; note = `Created ${files.length} ${fmt.toUpperCase()} picture${files.length === 1 ? "" : "s"}.`;
    } else if (tool === "extract_images") {
      const r = await extractImages(fileA, stem, progress); op = "extract_images";
      if (!r.files.length) bad(r.found ? "The pictures in this PDF use a format that cannot be extracted." : "No pictures were found in this PDF.");
      files = r.files; options = { images: files.length };
      note = `Extracted ${files.length} picture${files.length === 1 ? "" : "s"}.` + (r.skipped ? ` ${r.skipped} could not be extracted (unsupported format).` : "");
    } else if (tool === "crop") {
      if (!opts.frac || opts.frac.w < 0.01 || opts.frac.h < 0.01) bad("Drag a box on the page first.");
      const sel = opts.apply === "all" ? pickPages("", pagesA) : opts.apply === "one" ? { pages: [opts.page - 1] } : pickPages(opts.text, pagesA);
      if (sel.error) bad(sel.error); if (!opts.text && opts.apply === "range") bad("Type the pages to crop.");
      single = { blob: await cropPdf(fileA, sel.pages, opts.frac, progress), name: `${stem}-cropped.pdf` }; op = "crop_pdf"; options = { pages: sel.pages.length };
      note = `Cropped ${sel.pages.length} page${sel.pages.length === 1 ? "" : "s"}.`;
    } else if (tool === "numbers") {
      let from = 1, to = pagesA;
      if (opts.text.trim()) { const r = pickPages(opts.text, pagesA); if (r.error) bad(r.error); from = r.pages[0] + 1; to = r.pages[r.pages.length - 1] + 1; }
      if (!(opts.size >= 6) || !Number.isFinite(opts.start)) bad("Check the start number and font size.");
      const r = await addPageNumbers(fileA, { ...opts, from, to }, progress);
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
    try { await recordResult(user, fileA, op, blob, { download_name: name, output_format: ext, options }); resultBox.append(h("p", { class: "muted small" }, "Saved to History.")); }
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

const runBtn = h("button", { type: "button", onclick: run }, "Run");
function selectTool(id) {
  tool = id; opts = {}; resultBox.replaceChildren(); errorBox.replaceChildren();
  history.replaceState(null, "", `?tool=${id}`);
  tiles.querySelectorAll(".op-tile").forEach((t) => t.setAttribute("aria-checked", String(t.dataset.tool === id)));
  buildOptions();
}
list.forEach((t) => tiles.append(h("button", { type: "button", class: "sec op-tile", role: "radio", "data-tool": t.id, "aria-checked": String(t.id === tool), onclick: () => selectTool(t.id) }, t.title, h("span", null, t.text))));

$("#app").append(h("section", { class: "page-head" }, h("h1", null, "PDF Tools"), h("p", { class: "muted" }, "Split, convert, crop, number and compare PDFs. Files stay in your browser; results are saved to History.")),
  tiles, info, dropA.box, dropA.inp, dropB.box, dropB.inp, errorBox, optionBox, h("p", null, runBtn), progressBox, resultBox);
buildOptions();
if (params.get("file")) {
  const passed = await takeHandoff();
  history.replaceState(null, "", `?tool=${tool}`);
  if (passed && /\.pdf$/i.test(passed.name)) await pick("A", passed);
}

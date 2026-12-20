// Browser engine for the extra PDF tools: split, PDF to images, extract images, crop, page numbers, compare.
// Everything runs in the browser. The decisions (ranges, positions, rotation maths, diffs) live in pdfLogic.js.
import { loadScript } from "./util.js";
import { openPdf, renderPage } from "./processing.js";
import { cropRect, placeNumber, formatPageNumber, numberingPlan, diffText, pixelDiff, CHANGED_RATIO, partFileName, unpredict, samplesToRgba } from "./pdfLogic.js";

const pdfLib = async () => { await loadScript("pdf-lib.min.js"); return PDFLib; };
const noop = () => {};
const blobOf = (bytes, type) => new Blob([bytes], { type });
const canvasBlob = (canvas, type, quality) => new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not create the picture."))), type, quality));

export async function loadSource(file) {
  const L = await pdfLib();
  try { return await L.PDFDocument.load(new Uint8Array(await file.arrayBuffer())); }
  catch (e) { throw new Error(/encrypt/i.test(e?.message) ? "Password-protected PDFs are not supported." : "This PDF could not be read. It may be corrupted."); }
}

export async function makeZip(files) {
  await loadScript("jszip.min.js");
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.blob);
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
}

// ----- split / extract -----
// plan.files = [{ label, pages:[0-based] }] from splitPlan(). Returns [{ name, blob }].
export async function splitPdf(file, plan, stem, progress = noop) {
  const L = await pdfLib(), src = await loadSource(file), out = [];
  for (const [i, part] of plan.files.entries()) {
    progress({ label: `Creating file ${i + 1} of ${plan.files.length}`, fraction: i / plan.files.length });
    const doc = await L.PDFDocument.create();
    for (const p of await doc.copyPages(src, part.pages)) doc.addPage(p);
    out.push({ name: partFileName(stem, part.label), blob: blobOf(await doc.save(), "application/pdf") });
  }
  return out;
}

// ----- PDF to JPG / PNG -----
export async function pdfToImages(file, pages, { fmt = "jpg", dpi = 150, quality = 0.9 } = {}, stem, progress = noop) {
  const doc = await openPdf(file), out = [], pad = String(doc.numPages).length;
  for (const [i, idx] of pages.entries()) {
    progress({ label: `Rendering page ${idx + 1} (${i + 1} of ${pages.length})`, fraction: i / pages.length });
    const { canvas } = await renderPage(await doc.getPage(idx + 1), dpi);
    let src = canvas;
    if (fmt === "jpg") { // JPG has no transparency: paint on white first
      src = document.createElement("canvas"); src.width = canvas.width; src.height = canvas.height;
      const c = src.getContext("2d"); c.fillStyle = "#fff"; c.fillRect(0, 0, src.width, src.height); c.drawImage(canvas, 0, 0);
    }
    const blob = await canvasBlob(src, fmt === "jpg" ? "image/jpeg" : "image/png", quality);
    out.push({ name: `${stem}-page-${String(idx + 1).padStart(pad, "0")}.${fmt}`, blob });
    canvas.width = canvas.height = 1;
  }
  return out;
}

// ----- extract images -----
async function inflate(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
}
const num = (v, d) => (v && typeof v.asNumber === "function" ? v.asNumber() : d);
const nameOf = (x) => String(x?.decodeText?.() ?? x ?? "").replace(/^\//, "");
const filtersOf = (L, stream) => {
  const f = stream.dict.lookup(L.PDFName.of("Filter"));
  if (!f) return [];
  return f instanceof L.PDFArray ? f.asArray().map(nameOf) : [nameOf(f)];
};
const parmsOf = (L, stream) => {
  let p = stream.dict.lookup(L.PDFName.of("DecodeParms"));
  if (p instanceof L.PDFArray) p = p.lookup(0);
  return p && p.get ? p : null;
};
async function flateBytes(L, stream) {
  const raw = await inflate(stream.contents), p = parmsOf(L, stream);
  const g = (k, d) => num(p?.lookup(L.PDFName.of(k)), d);
  return { data: unpredict(raw, g("Predictor", 1), g("Colors", 1), g("BitsPerComponent", 8), g("Columns", 1)), predictor: g("Predictor", 1) };
}
// Returns { mime, bytes|rgba, w, h } for one image XObject, or null when its format is not supported.
async function readImage(L, stream) {
  const dict = stream.dict, N = L.PDFName.of;
  const w = num(dict.lookup(N("Width")), 0), h = num(dict.lookup(N("Height")), 0);
  const fl = filtersOf(L, stream);
  if (!w || !h) return null;
  if (fl.length === 1 && fl[0] === "DCTDecode") return { mime: "image/jpeg", bytes: stream.contents, w, h };
  if (fl.length > 1 || (fl.length === 1 && fl[0] !== "FlateDecode")) return null;
  const mask = dict.lookup(N("ImageMask"))?.asBoolean?.() === true;
  let bpc = mask ? 1 : num(dict.lookup(N("BitsPerComponent")), 8), components = 1, palette;
  const cs = dict.lookup(N("ColorSpace"));
  const csName = (x) => x?.decodeText?.() ?? "";
  if (!mask) {
    if (cs instanceof L.PDFName) components = { DeviceRGB: 3, DeviceGray: 1, DeviceCMYK: 4, CalRGB: 3, CalGray: 1 }[csName(cs)] ?? 0;
    else if (cs instanceof L.PDFArray) {
      const kind = csName(cs.lookup(0));
      if (kind === "ICCBased") components = num(cs.lookup(1)?.dict?.lookup(N("N")), 0);
      else if (kind === "Indexed" || kind === "I") {
        const base = cs.lookup(1), look = cs.lookup(3);
        const bn = base instanceof L.PDFName ? { DeviceRGB: 3, DeviceGray: 1 }[csName(base)] : base instanceof L.PDFArray && csName(base.lookup(0)) === "ICCBased" ? num(base.lookup(1)?.dict?.lookup(N("N")), 0) : 0;
        let table = look?.asBytes?.() ?? (look?.contents && !filtersOf(L, look).length ? look.contents : null);
        if (!table || ![1, 3].includes(bn)) return null;
        palette = bn === 3 ? table : Uint8Array.from(Array.from(table, (v) => [v, v, v]).flat());
      } else components = 0;
    } else components = 0;
    if (palette) components = 1;
    if (!components) return null;
  }
  const { data } = await flateBytes(L, stream);
  let alpha;
  const sm = dict.lookup(N("SMask"));
  if (sm?.dict && num(sm.dict.lookup(N("Width")), 0) === w && num(sm.dict.lookup(N("Height")), 0) === h && filtersOf(L, sm).join() === "FlateDecode" && num(sm.dict.lookup(N("BitsPerComponent")), 8) === 8) alpha = (await flateBytes(L, sm)).data;
  const rgba = samplesToRgba({ width: w, height: h, bpc, components, palette, alpha }, data);
  return rgba ? { mime: "image/png", rgba, w, h } : null;
}

export async function extractImages(file, stem, progress = noop) {
  const L = await pdfLib(), doc = await loadSource(file), out = [], skipped = { n: 0 };
  const items = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof L.PDFRawStream && o.dict.lookup(L.PDFName.of("Subtype")) === L.PDFName.of("Image"));
  for (const [i, [, stream]] of items.entries()) {
    progress({ label: `Reading picture ${i + 1} of ${items.length}`, fraction: i / Math.max(1, items.length) });
    let img = null;
    try { img = await readImage(L, stream); } catch { img = null; }
    if (!img) { skipped.n++; continue; }
    const n = String(out.length + 1).padStart(3, "0");
    if (img.mime === "image/jpeg") out.push({ name: `${stem}-image-${n}.jpg`, blob: blobOf(img.bytes, "image/jpeg") });
    else {
      const c = new OffscreenCanvas(img.w, img.h);
      c.getContext("2d").putImageData(new ImageData(img.rgba, img.w, img.h), 0, 0);
      out.push({ name: `${stem}-image-${n}.png`, blob: await c.convertToBlob({ type: "image/png" }) });
    }
  }
  return { files: out, skipped: skipped.n, found: items.length };
}

// ----- crop -----
// jobs: [{ page (0-based), frac }]. Each frac is the box drawn on the DISPLAYED page, as fractions 0..1 from its top-left corner.
// Pages that are not listed stay exactly as they are.
export async function cropPdf(file, jobs, progress = noop) {
  const L = await pdfLib(), doc = await loadSource(file);
  let done = 0;
  for (const { page: i, frac } of jobs) {
    const page = doc.getPage(i), b = page.getCropBox();
    const r = cropRect(frac, { x: b.x, y: b.y, w: b.width, h: b.height }, page.getRotation().angle);
    if (!r) throw new Error(`The crop box on page ${i + 1} is too small. Drag a bigger area.`);
    page.setCropBox(r.x, r.y, r.w, r.h);
    page.setMediaBox(r.x, r.y, r.w, r.h);
    progress({ label: `Cropping page ${i + 1}`, fraction: ++done / jobs.length });
  }
  return blobOf(await doc.save(), "application/pdf");
}

// ----- page numbers -----
export async function addPageNumbers(file, { fmt, pos, start, size, skipFirst, from, to, only }, progress = noop) {
  const L = await pdfLib(), doc = await loadSource(file), font = await doc.embedFont(L.StandardFonts.Helvetica);
  const total = doc.getPageCount(), plan = numberingPlan(total, { start, skipFirst, from, to, only });
  if (!plan.length) throw new Error("No page would get a number. Check the page range.");
  for (const [k, item] of plan.entries()) {
    const page = doc.getPage(item.index), b = page.getMediaBox();
    const text = formatPageNumber(fmt, item.number, start + total - 1);
    const at = placeNumber(pos, b.width, b.height, page.getRotation().angle, font.widthOfTextAtSize(text, size), size);
    page.drawText(text, { x: b.x + at.x, y: b.y + at.y, size, font, color: L.rgb(0.15, 0.15, 0.15), rotate: L.degrees(at.angle) });
    if (k % 20 === 0) progress({ label: `Numbering page ${item.index + 1}`, fraction: k / plan.length });
  }
  return { blob: blobOf(await doc.save(), "application/pdf"), count: plan.length };
}

// ----- compare -----
async function pageText(page) {
  const t = await page.getTextContent();
  return t.items.map((x) => x.str).join(" ").replace(/\s+/g, " ").trim();
}
const pixels = (canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
function fitCanvas(src, w, h) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(src, 0, 0);
  return c;
}
// Returns one row per page: { page, status: "same"|"changed"|"added"|"removed", ratio, text, urls:{a,b,diff} }. Pictures are kept only for changed pages.
export async function comparePdfs(fileA, fileB, progress = noop, { dpi = 90, keepImages = 60 } = {}) {
  const A = await openPdf(fileA), B = await openPdf(fileB), n = Math.max(A.numPages, B.numPages), rows = [];
  const url = async (c) => URL.createObjectURL(await canvasBlob(c, "image/png"));
  let kept = 0;
  for (let i = 1; i <= n; i++) {
    progress({ label: `Comparing page ${i} of ${n}`, fraction: (i - 1) / n });
    const pa = i <= A.numPages ? await A.getPage(i) : null, pb = i <= B.numPages ? await B.getPage(i) : null;
    const text = diffText(pa ? await pageText(pa) : "", pb ? await pageText(pb) : "");
    if (!pa || !pb) { rows.push({ page: i, status: pa ? "removed" : "added", ratio: 1, text, urls: null }); continue; }
    const ra = (await renderPage(pa, dpi)).canvas, rb = (await renderPage(pb, dpi)).canvas;
    const w = Math.max(ra.width, rb.width), hh = Math.max(ra.height, rb.height), ca = fitCanvas(ra, w, hh), cb = fitCanvas(rb, w, hh);
    const d = pixelDiff(pixels(ca), pixels(cb));
    const changed = d.ratio > CHANGED_RATIO || !text.same;
    let urls = null;
    if (changed && kept < keepImages) {
      kept++;
      const dc = fitCanvas(ca, w, hh), ctx = dc.getContext("2d"), img = ctx.getImageData(0, 0, w, hh);
      for (let p = 0; p < d.mask.length; p++) { const k = p * 4; if (d.mask[p]) { img.data[k] = 230; img.data[k + 1] = 40; img.data[k + 2] = 70; } else { img.data[k] = 255 - (255 - img.data[k]) * 0.35; img.data[k + 1] = 255 - (255 - img.data[k + 1]) * 0.35; img.data[k + 2] = 255 - (255 - img.data[k + 2]) * 0.35; } }
      ctx.putImageData(img, 0, 0);
      urls = { a: await url(ca), b: await url(cb), diff: await url(dc) };
    }
    rows.push({ page: i, status: changed ? "changed" : "same", ratio: d.ratio, text, urls });
  }
  return { rows, pagesA: A.numPages, pagesB: B.numPages };
}

// A short PDF report of a comparison, saved in History.
export async function compareReport(rows, nameA, nameB) {
  const L = await pdfLib(), doc = await L.PDFDocument.create(), font = await doc.embedFont(L.StandardFonts.Helvetica);
  const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, "?");
  const lines = [`Comparison report`, `A: ${ascii(nameA)}`, `B: ${ascii(nameB)}`, `Changed pages: ${rows.filter((r) => r.status !== "same").length} of ${rows.length}`, "",
    ...rows.map((r) => `Page ${r.page}: ${r.status}${r.status === "same" ? "" : ` (${r.text.added} words added, ${r.text.removed} removed, ${(r.ratio * 100).toFixed(1)}% of the picture differs)`}`)];
  let page, y = 0;
  for (const line of lines) {
    if (!page || y < 50) { page = doc.addPage([595.28, 841.89]); y = 790; }
    page.drawText(line.slice(0, 95), { x: 50, y, size: 11, font });
    y -= 18;
  }
  return blobOf(await doc.save(), "application/pdf");
}

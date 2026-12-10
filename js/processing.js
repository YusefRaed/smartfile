import { LEVELS } from "./config.js";
import { buildImagePdf } from "./imagePdf.js";
import { AppError, h, loadScript } from "./util.js";

const noop = () => {};
const MB = 1048576;

export async function validateFile(file, ext, limitBytes) {
  if (file.size === 0) throw new AppError("The file is empty.");
  if (file.size > limitBytes) throw new AppError(`File too large. Your limit is ${Math.round(limitBytes / MB)} MB.`);
  if (ext === "pdf") {
    const head = new TextDecoder("latin1").decode(await file.slice(0, 1024).arrayBuffer());
    if (!head.trimStart().startsWith("%PDF-")) throw new AppError("This is not a valid PDF file.");
    return;
  }
  if (ext === "jpg" || ext === "jpeg") {
    const [a, b, c] = new Uint8Array(await file.slice(0, 3).arrayBuffer());
    if (a !== 0xff || b !== 0xd8 || c !== 0xff) throw new AppError("This is not a valid JPG file.");
    return;
  }
  await loadScript("jszip.min.js");
  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new AppError(`This is not a valid .${ext} file.`);
  }
  const entries = Object.values(zip.files);
  const total = entries.reduce((s, f) => s + (f._data?.uncompressedSize || 0), 0);
  if (entries.length > 5000 || total > 500 * MB) throw new AppError("File rejected: unsafe archive size.");
  if (!zip.file(ext === "docx" ? "word/document.xml" : "xl/workbook.xml")) throw new AppError(`This is not a valid .${ext} file.`);
}

async function reencode(bytes, mime, { quality, maxDim, jpeg }) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const hgt = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, hgt);
  const ctx = canvas.getContext("2d");
  if (jpeg) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, hgt);
  }
  ctx.drawImage(bmp, 0, 0, w, hgt);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: jpeg ? "image/jpeg" : "image/png", quality });
  return { blob, w, h: hgt };
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function unpredictPng(data, rowBytes, bpp) {
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const f = data[r * (rowBytes + 1)];
    const src = r * (rowBytes + 1) + 1;
    const dst = r * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = r > 0 ? out[dst - rowBytes + i] : 0;
      const c = r > 0 && i >= bpp ? out[dst - rowBytes + i - bpp] : 0;
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

export async function compressPdf(file, level, progress = noop) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFArray, PDFNumber } = PDFLib;
  const { quality, maxDim } = LEVELS[level];
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(String(e?.message)) || e?.constructor?.name === "EncryptedPDFError") throw new AppError("Password-protected PDFs are not supported.");
    throw e;
  }
  const N = (s) => PDFName.of(s);
  const images = [...doc.context.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image"));
  let done = 0;
  for (const [ref, obj] of images) {
    progress({ label: `Optimising image ${++done} of ${images.length}`, fraction: done / images.length });
    try {
      const d = obj.dict;
      if (d.get(N("ImageMask")) || d.get(N("Mask"))) continue;
      const filter = d.get(N("Filter"));
      const width = d.get(N("Width"))?.asNumber();
      const height = d.get(N("Height"))?.asNumber();
      if (!width || !height || obj.contents.length < 20000) continue;
      let encoded = null;
      if (filter === N("DCTDecode")) {
        encoded = await reencode(obj.contents, "image/jpeg", { quality, maxDim, jpeg: true });
      } else if (filter === N("FlateDecode") && width * height >= 150000 && d.get(N("BitsPerComponent"))?.asNumber() === 8) {
        const cs = d.get(N("ColorSpace"));
        if (cs instanceof PDFArray) continue;
        let raw = await inflate(obj.contents);
        const parms = d.get(N("DecodeParms"));
        const predictor = parms instanceof PDFDict ? parms.get(N("Predictor"))?.asNumber() ?? 1 : 1;
        let comps = Math.round(raw.length / (width * height));
        if (predictor >= 10) {
          comps = parms.get(N("Colors"))?.asNumber() ?? 1;
          raw = unpredictPng(raw, width * comps, comps);
        } else if (predictor !== 1) continue;
        if ((comps !== 1 && comps !== 3) || raw.length < width * height * comps) continue;
        const rgba = new Uint8ClampedArray(width * height * 4);
        for (let i = 0, p = 0; i < width * height; i++) {
          rgba[p++] = raw[i * comps];
          rgba[p++] = raw[i * comps + (comps === 3 ? 1 : 0)];
          rgba[p++] = raw[i * comps + (comps === 3 ? 2 : 0)];
          rgba[p++] = 255;
        }
        const src = new OffscreenCanvas(width, height);
        src.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
        const png = await src.convertToBlob({ type: "image/png" });
        encoded = await reencode(new Uint8Array(await png.arrayBuffer()), "image/png", { quality, maxDim, jpeg: true });
      }
      if (!encoded || encoded.blob.size >= obj.contents.length * 0.9) continue;
      const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
      const dict = doc.context.obj({ Type: "XObject", Subtype: "Image", Width: encoded.w, Height: encoded.h, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" });
      const smask = d.get(N("SMask"));
      if (smask) dict.set(N("SMask"), smask);
      doc.context.assign(ref, PDFRawStream.of(dict, bytes));
    } catch {
      /* keep the original image */
    }
  }
  return new Blob([await doc.save({ useObjectStreams: true })], { type: "application/pdf" });
}

export async function compressOffice(file, level, progress = noop) {
  await loadScript("jszip.min.js");
  const { quality, maxDim } = LEVELS[level];
  const zip = await JSZip.loadAsync(file);
  const media = Object.keys(zip.files).filter((n) => /\/media\/.+\.(jpe?g|png)$/i.test(n));
  let done = 0;
  for (const name of media) {
    progress({ label: `Optimising image ${++done} of ${media.length}`, fraction: done / media.length });
    try {
      const bytes = await zip.file(name).async("uint8array");
      const jpeg = /\.jpe?g$/i.test(name);
      const out = await reencode(bytes, jpeg ? "image/jpeg" : "image/png", { quality, maxDim, jpeg });
      if (out.blob.size < bytes.length) zip.file(name, await out.blob.arrayBuffer());
    } catch {
      /* keep the original image */
    }
  }
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 9 }, mimeType: file.type });
}

function sanitize(node) {
  node.querySelectorAll("script,iframe,object,embed,link,style,form").forEach((n) => n.remove());
  node.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      if (a.name.startsWith("on") || (["href", "src"].includes(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    }
  });
  return node;
}

function stageFor(html, className) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const root = h("div", { class: className });
  root.append(...sanitize(parsed.body).childNodes);
  const stage = h("div", { class: "render-stage" }, root);
  document.body.append(stage);
  return { root, stage };
}

async function renderToPdf(root, pdf, { landscape = false, progress = noop, label = "Rendering" } = {}) {
  await loadScript("html2canvas.min.js");
  await Promise.all([...root.querySelectorAll("img")].map((i) => i.decode().catch(() => null)));
  const pageW = landscape ? 841.89 : 595.28, pageH = landscape ? 595.28 : 841.89, margin = 36;
  const contentW = pageW - margin * 2, contentH = pageH - margin * 2;
  const rootRect = root.getBoundingClientRect();
  const cssW = rootRect.width;
  const ptPerPx = contentW / cssW;
  const pageHpx = contentH / ptPerPx;
  const total = Math.ceil(root.scrollHeight);
  const rects = [...root.querySelectorAll(":scope > *, tr, li, p")].map((e) => {
    const r = e.getBoundingClientRect();
    return { top: r.top - rootRect.top, bottom: r.bottom - rootRect.top };
  });
  const cuts = [];
  let start = 0;
  while (start < total - 1) {
    const end = start + pageHpx;
    if (end >= total) {
      cuts.push([start, total]);
      break;
    }
    let cut = end;
    for (const r of rects) if (r.top < end && r.bottom > end && r.top > start + pageHpx * 0.25) cut = Math.min(cut, r.top);
    cuts.push([start, cut]);
    start = cut;
  }
  if (!cuts.length) cuts.push([0, Math.max(total, 10)]);
  let i = 0;
  for (const [y0, y1] of cuts) {
    progress({ label: `${label}: page ${++i} of ${cuts.length}`, fraction: i / cuts.length });
    const canvas = await html2canvas(root, { scale: 2, backgroundColor: "#ffffff", x: 0, y: y0, width: cssW, height: y1 - y0, scrollX: 0, scrollY: 0, logging: false });
    const jpg = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.88));
    const img = await pdf.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
    const page = pdf.addPage([pageW, pageH]);
    const hPt = (y1 - y0) * ptPerPx;
    page.drawImage(img, { x: margin, y: pageH - margin - hPt, width: contentW, height: hPt });
  }
}

export async function wordToPdf(file, progress = noop) {
  await Promise.all([loadScript("pdf-lib.min.js"), loadScript("mammoth.browser.min.js"), loadScript("html2canvas.min.js")]);
  progress({ label: "Reading Word document", fraction: 0.05 });
  const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  const { root, stage } = stageFor(result.value || "<p></p>", "doc-render");
  try {
    const pdf = await PDFLib.PDFDocument.create();
    await renderToPdf(root, pdf, { progress, label: "Rendering" });
    return new Blob([await pdf.save()], { type: "application/pdf" });
  } finally {
    stage.remove();
  }
}

export async function excelToPdf(file, progress = noop) {
  await Promise.all([loadScript("pdf-lib.min.js"), loadScript("xlsx.full.min.js"), loadScript("html2canvas.min.js")]);
  progress({ label: "Reading workbook", fraction: 0.05 });
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true, sheetRows: 5001 });
  const pdf = await PDFLib.PDFDocument.create();
  let n = 0;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws["!ref"]) continue;
    const { root, stage } = stageFor(`<h3>${"" }</h3>` + XLSX.utils.sheet_to_html(ws, { header: "", footer: "" }), "sheet-render");
    root.querySelector("h3").textContent = name;
    try {
      const table = root.querySelector("table");
      if (table && table.scrollWidth > root.clientWidth) table.style.zoom = String(root.clientWidth / table.scrollWidth);
      await renderToPdf(root, pdf, { landscape: true, progress, label: `Sheet ${++n} of ${wb.SheetNames.length}` });
    } finally {
      stage.remove();
    }
  }
  if (pdf.getPageCount() === 0) throw new AppError("The workbook has no data to convert.");
  return new Blob([await pdf.save()], { type: "application/pdf" });
}

export async function jpgToPdf(file, progress = noop) {
  await loadScript("pdf-lib.min.js");
  progress({ label: "Creating PDF", fraction: 0.3 });
  const out = await buildImagePdf(PDFLib, new Uint8Array(await file.arrayBuffer()));
  return new Blob([out], { type: "application/pdf" });
}

let pdfjsPromise;
export function pdfjs() {
  pdfjsPromise ||= import("../libs/pdfjs/pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL("../libs/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
    return m;
  });
  return pdfjsPromise;
}

export async function openPdf(file) {
  const lib = await pdfjs();
  try {
    return await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new AppError("Password-protected PDFs are not supported.");
    throw new AppError("This PDF could not be read. It may be corrupted.");
  }
}

export async function renderPage(page, dpi) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(dpi / 72, 5000 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
  return { canvas, size: [base.width, base.height] };
}

const workers = new Map();
export async function ocrWorker(lang) {
  await loadScript("tesseract/tesseract.min.js");
  if (!workers.has(lang)) {
    const base = new URL("../libs/tesseract/", import.meta.url).href;
    workers.set(lang, Tesseract.createWorker(lang.split("+"), 1, { workerPath: base + "worker.min.js", corePath: base, langPath: base + "lang", gzip: true, workerBlobURL: false }));
  }
  return workers.get(lang);
}
export async function terminateWorkers() {
  for (const p of workers.values()) (await p).terminate();
  workers.clear();
}

export async function ocrPdf(file, lang, maxPages, progress = noop) {
  await loadScript("pdf-lib.min.js");
  const src = await openPdf(file);
  if (src.numPages > maxPages) throw new AppError(`This PDF has ${src.numPages} pages. OCR is limited to ${maxPages} pages on your plan.`);
  const { PDFDocument } = PDFLib;
  const original = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const worker = await ocrWorker(lang);
  let recognised = 0, skipped = 0;
  for (let i = 1; i <= src.numPages; i++) {
    progress({ label: `OCR page ${i} of ${src.numPages}`, fraction: (i - 1) / src.numPages });
    const page = await src.getPage(i);
    const text = (await page.getTextContent()).items.map((t) => t.str).join("").trim();
    if (text.length > 20) {
      const [copy] = await out.copyPages(original, [i - 1]);
      out.addPage(copy);
      skipped++;
      continue;
    }
    const { canvas, size } = await renderPage(page, 200);
    const jpg = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    const { data } = await worker.recognize(jpg, {}, { pdf: true });
    const ocrDoc = await PDFDocument.load(new Uint8Array(data.pdf));
    const [copy] = await out.copyPages(ocrDoc, [0]);
    const { width, height } = copy.getSize();
    copy.scaleContent(size[0] / width, size[1] / height);
    copy.setSize(size[0], size[1]);
    out.addPage(copy);
    recognised++;
  }
  progress({ label: "Saving", fraction: 1 });
  return { blob: new Blob([await out.save()], { type: "application/pdf" }), note: `OCR finished. ${recognised} page(s) recognised` + (skipped ? `, ${skipped} already had text.` : ".") };
}

function pageParagraphs(items) {
  const words = items.filter((i) => i.str.trim()).map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], size: Math.hypot(i.transform[0], i.transform[1]) || 10, w: i.width }));
  words.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const w of words) {
    const line = lines.find((l) => Math.abs(l.y - w.y) < Math.max(2, w.size * 0.4));
    if (line) line.items.push(w);
    else lines.push({ y: w.y, size: w.size, items: [w] });
  }
  const paras = [];
  let prev = null;
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    let text = "";
    l.items.forEach((it, idx) => {
      const gap = idx ? it.x - (l.items[idx - 1].x + l.items[idx - 1].w) : 0;
      text += (idx && gap > l.size * 0.15 && !text.endsWith(" ") && !it.s.startsWith(" ") ? " " : "") + it.s;
    });
    const sameBlock = prev && prev.y - l.y < prev.size * 1.8 && Math.abs(prev.size - l.size) / prev.size < 0.15;
    if (sameBlock) paras[paras.length - 1].text += " " + text.trim();
    else paras.push({ text: text.trim(), size: l.size });
    prev = l;
  }
  return paras;
}

const xmlEscape = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isRtl = (s) => (s.match(/[\u0590-\u08FF]/g) || []).length > s.length / 3;

export async function buildDocx(pages) {
  await loadScript("jszip.min.js");
  const sizes = pages.flat().map((p) => p.size).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] || 11;
  let body = "";
  pages.forEach((paras, pi) => {
    if (pi > 0) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    for (const p of paras) {
      const heading = p.size >= median * 1.25;
      const half = Math.max(16, Math.min(72, Math.round((heading ? p.size : Math.max(p.size, 10)) * 2)));
      const rtl = isRtl(p.text);
      body += `<w:p><w:pPr>${rtl ? "<w:bidi/>" : ""}<w:spacing w:after="120"/></w:pPr><w:r><w:rPr>${heading ? "<w:b/>" : ""}${rtl ? "<w:rtl/>" : ""}<w:sz w:val="${half}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(p.text)}</w:t></w:r></w:p>`;
    }
  });
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}

export async function pdfToWord(file, lang, progress = noop) {
  const src = await openPdf(file);
  const pages = [];
  let ocrPages = 0;
  for (let i = 1; i <= src.numPages; i++) {
    progress({ label: `Reading page ${i} of ${src.numPages}`, fraction: (i - 1) / src.numPages });
    const page = await src.getPage(i);
    let paras = pageParagraphs((await page.getTextContent()).items);
    if (paras.map((p) => p.text).join("").length < 20) {
      progress({ label: `Page ${i} has no text, running OCR`, fraction: (i - 1) / src.numPages });
      const { canvas } = await renderPage(page, 200);
      const jpg = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
      const { data } = await (await ocrWorker(lang)).recognize(jpg);
      paras = data.text.split(/\n\s*\n/).map((t) => ({ text: t.replace(/\s*\n\s*/g, " ").trim(), size: 11 })).filter((p) => p.text);
      ocrPages++;
    }
    pages.push(paras);
  }
  if (!pages.flat().length) throw new AppError("No text could be found in this PDF.");
  return { blob: await buildDocx(pages), note: ocrPages ? `Converted. ${ocrPages} scanned page(s) were read with OCR.` : "Converted successfully (text only, layout is simplified)." };
}

export async function run(op, file, { level = "medium", lang = "eng", maxOcrPages = 10 } = {}, progress = noop) {
  const ext = file.name.split(".").pop().toLowerCase();
  if (op === "compress") {
    const blob = ext === "pdf" ? await compressPdf(file, level, progress) : await compressOffice(file, level, progress);
    if (blob.size >= file.size) return { blob: file.slice(0, file.size, file.type), note: "File is already well optimised." };
    return { blob, note: `Compressed ${Math.max(0, 100 - Math.round((blob.size * 100) / file.size))}% smaller.` };
  }
  if (op === "word_to_pdf") return { blob: await wordToPdf(file, progress), note: "Converted successfully." };
  if (op === "excel_to_pdf") return { blob: await excelToPdf(file, progress), note: "Converted successfully." };
  if (op === "jpg_to_pdf") return { blob: await jpgToPdf(file, progress), note: "Converted successfully." };
  if (op === "pdf_to_word") return pdfToWord(file, lang, progress);
  if (op === "ocr") return ocrPdf(file, lang, maxOcrPages, progress);
  throw new AppError("Invalid options.");
}

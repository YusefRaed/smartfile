import { AppError, loadScript } from "./util.js";
import { pdfjs } from "./processing.js";

// ---------- Pure helpers ----------

// Group pdf.js text runs into editable lines. Runs on one baseline that sit close together become one line;
// distant runs (table columns) stay separate so editing one cell never moves another.
export function groupTextLines(items) {
  const runs = [];
  for (const it of items || []) {
    if (typeof it.str !== "string" || !it.str.trim() || !Array.isArray(it.transform)) continue;
    const [a, b, c, , e, f] = it.transform;
    if (Math.abs(b) > 0.1 || Math.abs(c) > 0.1) continue; // rotated text is left untouched
    runs.push({ s: it.str, x: e, y: f, size: Math.hypot(a, b) || it.height || 10, w: it.width || 0, font: it.fontName });
  }
  runs.sort((p, q) => q.y - p.y || p.x - q.x);
  const rows = [];
  for (const r of runs) {
    const row = rows.find((w) => Math.abs(w.y - r.y) <= Math.max(1.5, r.size * 0.3));
    if (row) row.items.push(r);
    else rows.push({ y: r.y, items: [r] });
  }
  const out = [];
  for (const row of rows) {
    row.items.sort((p, q) => p.x - q.x);
    let cur = null;
    for (const r of row.items) {
      const gap = cur ? r.x - (cur.x + cur.width) : 0;
      if (cur && gap <= Math.max(cur.size, r.size) * 0.8) {
        const space = gap > cur.size * 0.15 && !cur.text.endsWith(" ") && !r.s.startsWith(" ") ? " " : "";
        cur.text += space + r.s;
        cur.width = Math.max(cur.width, r.x + r.w - cur.x);
        cur.size = Math.max(cur.size, r.size);
        if (r.s.length > cur.best) { cur.best = r.s.length; cur.font = r.font; cur.dom = r.size; }
      } else {
        cur = { text: r.s, x: r.x, y: row.y, size: r.size, width: r.w, font: r.font, best: r.s.length, dom: r.size };
        out.push(cur);
      }
    }
  }
  out.sort((p, q) => q.y - p.y || p.x - q.x);
  // The longest run decides the line's font and size, so one small superscript never shrinks the whole line.
  return out.map(({ best, dom, ...l }, i) => ({ ...l, size: dom || l.size, id: i }));
}

// ---------- Font matching (pure, unit tested) ----------
export const FONT_CSS = { sans: 'Arial, Helvetica, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
const STANDARD = {
  sans: ["Helvetica", "HelveticaBold", "HelveticaOblique", "HelveticaBoldOblique"],
  serif: ["TimesRoman", "TimesRomanBold", "TimesRomanItalic", "TimesRomanBoldItalic"],
  mono: ["Courier", "CourierBold", "CourierOblique", "CourierBoldOblique"],
};
export const standardFontName = (fam, bold, italic) => (STANDARD[fam] || STANDARD.sans)[(bold ? 1 : 0) + (italic ? 2 : 0)];

// Work out family/bold/italic from a PDF font name (e.g. "ABCDEF+Times-BoldItalic") and pdf.js' generic family.
export function classifyFont(name = "", generic = "") {
  const n = String(name || "").replace(/^[A-Z]{6}\+/, "");
  const b = /bold|black|heavy|semibold|demi/i.test(n);
  const i = /italic|oblique|-it\b|ital\b/i.test(n);
  let fam = "sans";
  if (/courier|mono|consolas|typewriter|menlo/i.test(n) || generic === "monospace") fam = "mono";
  else if (/sans|arial|helvet|calibri|verdana|tahoma|segoe|roboto|gothic|open ?sans/i.test(n)) fam = "sans";
  else if (/times|georgia|garamond|palatino|cambria|minion|bodoni|didot|serif|roman|book/i.test(n) || generic === "serif") fam = "serif";
  return { fam, b, i };
}

// Horizontal stretch that makes our substitute font occupy the same width as the original text.
export function fitFactor(originalWidth, measuredWidth) {
  if (!(originalWidth > 0) || !(measuredWidth > 0)) return 1;
  const k = originalWidth / measuredWidth;
  return k >= 0.75 && k <= 1.3 ? k : 1;
}

// Snaps a dragged rectangle (PDF points, y up) to the text lines it covers, so highlights and underlines look tidy.
export function snapToText(r, lines) {
  let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
  for (const l of lines || []) {
    const ly0 = l.y - l.size * 0.22, ly1 = l.y + l.size * 0.85;
    const xo = Math.min(r.x + r.w, l.x + l.width) - Math.max(r.x, l.x);
    const yo = Math.min(r.y + r.h, ly1) - Math.max(r.y, ly0);
    if (xo > 0 && yo > (ly1 - ly0) * 0.35) { y0 = Math.min(y0, ly0); y1 = Math.max(y1, ly1); x0 = Math.min(x0, l.x); x1 = Math.max(x1, l.x + l.width); }
  }
  if (y0 === Infinity) return r;
  const left = Math.max(r.x, x0), right = Math.min(r.x + r.w, x1);
  return { ...r, x: left, w: Math.max(1, right - left), y: y0, h: y1 - y0 };
}

// Finds where pictures are drawn on a page from pdf.js' operator list (PDF points, y up). OPS is pdfjs.OPS.
export function imageBoxes(opList, OPS, min = 6) {
  const fns = opList?.fnArray || [], args = opList?.argsArray || [];
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const paint = new Set(["paintImageXObject", "paintInlineImageXObject", "paintImageMaskXObject", "paintJpegXObject"].map((n) => OPS[n]).filter((v) => v !== undefined));
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [], out = [];
  for (let i = 0; i < fns.length; i++) {
    const f = fns[i];
    if (f === OPS.save) stack.push(m);
    else if (f === OPS.restore) m = stack.pop() || m;
    else if (f === OPS.transform) m = mul(m, args[i]);
    else if (f === OPS.paintFormXObjectBegin) { stack.push(m); if (Array.isArray(args[i]?.[0])) m = mul(m, args[i][0]); }
    else if (f === OPS.paintFormXObjectEnd) m = stack.pop() || m;
    else if (paint.has(f)) {
      const xs = [], ys = [];
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { xs.push(m[0] * u + m[2] * v + m[4]); ys.push(m[1] * u + m[3] * v + m[5]); }
      const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      if (w >= min && h >= min && !out.some((o) => Math.abs(o.x - x) < 1 && Math.abs(o.y - y) < 1 && Math.abs(o.w - w) < 1 && Math.abs(o.h - h) < 1)) out.push({ x, y, w, h });
    }
  }
  return out;
}

const isRtl = (s) => /[\u0590-\u08FF]/.test(s);

async function textAsImage(doc, text, size, color, o = {}) {
  const k = 4;
  const font = `${o.i ? "italic " : ""}${o.b ? "700 " : "400 "}${size * k}px ${FONT_CSS[o.fam] || FONT_CSS.sans}, "Segoe UI", sans-serif`;
  const probe = document.createElement("canvas").getContext("2d");
  probe.font = font;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(4, Math.ceil(probe.measureText(text).width) + 8);
  canvas.height = Math.ceil(size * k * 1.5);
  const ctx = canvas.getContext("2d");
  ctx.font = font;
  ctx.direction = isRtl(text) ? "rtl" : "ltr";
  ctx.textAlign = ctx.direction === "rtl" ? "right" : "left";
  ctx.fillStyle = `rgb(${color.join(",")})`;
  const base = size * k * 1.1;
  ctx.fillText(text, ctx.direction === "rtl" ? canvas.width - 4 : 4, base);
  const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
  const img = await doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
  return { img, w: canvas.width / k, h: canvas.height / k, below: (canvas.height - base) / k };
}

// ---------- Page organizer export ----------

export async function exportOrganized(bytes, pages) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, degrees } = PDFLib;
  if (!pages.length) throw new AppError("The document needs at least one page.");
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = await PDFDocument.create();
  for (const p of pages) {
    const [copy] = await out.copyPages(src, [p.src]);
    copy.setRotation(degrees((((copy.getRotation().angle + p.rotation) % 360) + 360) % 360));
    out.addPage(copy);
  }
  return new Blob([await out.save()], { type: "application/pdf" });
}

// Joins pages from several source PDFs. sources: Map(docId -> bytes); pages: [{ doc, src, rotation }] in final order.
export async function exportMerged(sources, pages) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, degrees } = PDFLib;
  if (!pages.length) throw new AppError("The document needs at least one page.");
  const loaded = new Map();
  const out = await PDFDocument.create();
  for (const p of pages) {
    if (!loaded.has(p.doc)) loaded.set(p.doc, await PDFDocument.load(sources.get(p.doc), { updateMetadata: false }));
    const [copy] = await out.copyPages(loaded.get(p.doc), [p.src]);
    copy.setRotation(degrees((((copy.getRotation().angle + p.rotation) % 360) + 360) % 360));
    out.addPage(copy);
  }
  return new Blob([await out.save()], { type: "application/pdf" });
}

// Writes a centered text watermark on every page. wm: { text, size, opacity, color:[r,g,b], angle }.
export async function applyWatermark(bytes, wm) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const text = String(wm.text || "").trim();
  if (!text) return new Blob([bytes], { type: "application/pdf" });
  let encodable = true;
  try { font.encodeText(text); } catch { encodable = false; }
  const img = encodable ? null : await textAsImage(doc, text, wm.size, wm.color, { b: true, fam: "sans" });
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const rot = page.getRotation().angle || 0;
    const a = ((Number(wm.angle) || 0) + rot) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    if (img) {
      const cx = img.w / 2, cy = img.h / 2;
      page.drawImage(img.img, { x: width / 2 - (cx * cos - cy * sin), y: height / 2 - (cx * sin + cy * cos), width: img.w, height: img.h, rotate: degrees(a * 180 / Math.PI), opacity: wm.opacity });
    } else {
      const w = font.widthOfTextAtSize(text, wm.size), cx = w / 2, cy = wm.size * 0.35;
      page.drawText(text, { x: width / 2 - (cx * cos - cy * sin), y: height / 2 - (cx * sin + cy * cos), size: wm.size, font, color: rgb(wm.color[0] / 255, wm.color[1] / 255, wm.color[2] / 255), opacity: wm.opacity, rotate: degrees(a * 180 / Math.PI) });
    }
  }
  return new Blob([await doc.save()], { type: "application/pdf" });
}

// ---------- Text editor export ----------
// byPage: { [pageIndex]: [ {type:"cover", x,y,w,h,color:[r,g,b]} | {type:"text", x,y,size,text,color:[r,g,b]} ] } in PDF points.
function readMarksFromPage(page) {
  try {
    const v = page.node.lookup(PDFLib.PDFName.of("SFEdits"));
    const txt = v?.decodeText?.();
    const list = txt ? JSON.parse(txt) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
const markDocs = new WeakMap();
// The covered-area marks of one page of a file (empty for files SmartFile did not edit).
export async function readEditMarks(bytes, pageIndex) {
  await loadScript("pdf-lib.min.js");
  if (!markDocs.has(bytes)) { try { markDocs.set(bytes, await PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true })); } catch { markDocs.set(bytes, false); } }
  const doc = markDocs.get(bytes);
  const page = doc ? doc.getPages()[pageIndex] : null;
  return page ? readMarksFromPage(page) : [];
}

export async function applyEdits(bytes, byPage, { flatten = false, progress = () => {} } = {}) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const fontCache = new Map();
  const fontFor = async (o) => {
    const key = standardFontName(o.fam, o.b, o.i);
    if (!fontCache.has(key)) fontCache.set(key, await doc.embedFont(StandardFonts[key]));
    return fontCache.get(key);
  };
  const pages = doc.getPages();
  const touched = [];
  const col = (c) => rgb(c[0] / 255, c[1] / 255, c[2] / 255);
  for (const [key, ops] of Object.entries(byPage)) {
    const idx = Number(key);
    const page = pages[idx];
    if (!page || !ops.length) continue;
    touched.push(idx);
    progress({ label: `Applying edits to page ${idx + 1}` });
    // Remember which areas now hide older text (see dropCoveredText in pdfLogic.js), so the file can be edited again cleanly.
    {
      const marks = readMarksFromPage(page), texts = ops.filter((x) => x.type === "text" && x.text);
      for (const c of ops.filter((x) => x.type === "cover")) {
        const ts = texts.filter((t) => t.x >= c.x - 3 && t.x <= c.x + c.w + 3 && t.y >= c.y - 3 && t.y <= c.y + c.h + 3).map((t) => String(t.text).slice(0, 200));
        marks.push([Math.round(c.x * 10) / 10, Math.round(c.y * 10) / 10, Math.round(c.w * 10) / 10, Math.round(c.h * 10) / 10, ts]);
      }
      try { page.node.set(PDFLib.PDFName.of("SFEdits"), PDFLib.PDFHexString.fromText(JSON.stringify(marks.slice(-300)))); } catch { /* the marks are optional */ }
    }
    for (const o of ops.filter((x) => x.type === "cover")) {
      let drawn = false;
      if (o.png) {
        try {
          const bin = atob(o.png.split(",")[1]);
          const img = await doc.embedPng(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
          page.drawImage(img, { x: o.x, y: o.y, width: o.w, height: o.h });
          drawn = true;
        } catch { /* fall back to a solid box */ }
      }
      if (!drawn) page.drawRectangle({ x: o.x, y: o.y, width: o.w, height: o.h, color: col(o.color), borderWidth: 0 });
    }
    for (const o of ops.filter((x) => x.type === "mark" && x.kind === "highlight")) {
      page.drawRectangle({ x: o.x, y: o.y, width: o.w, height: o.h, color: col(o.color), opacity: 0.45, blendMode: PDFLib.BlendMode.Multiply, borderWidth: 0 });
    }
    for (const o of ops.filter((x) => x.type === "text")) {
      if (!o.text) continue;
      const font = await fontFor(o);
      let encodable = true;
      try { font.encodeText(o.text); } catch { encodable = false; }
      const k = o.k && o.k > 0 ? o.k : 1;
      if (encodable) {
        // Stretch horizontally (about the text start) so the substitute font matches the original width.
        if (k !== 1) page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.concatTransformationMatrix(k, 0, 0, 1, o.x - k * o.x, 0));
        page.drawText(o.text, { x: o.x, y: o.y, size: o.size, font, color: col(o.color) });
        if (k !== 1) page.pushOperators(PDFLib.popGraphicsState());
      } else {
        const t = await textAsImage(doc, o.text, o.size, o.color, o);
        page.drawImage(t.img, { x: o.x, y: o.y - t.below, width: t.w * k, height: t.h });
      }
    }
    const stroke = (a, b, c, thickness, color) => page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness, color: col(color), lineCap: PDFLib.LineCapStyle.Round });
    for (const o of ops.filter((x) => x.type === "ink")) {
      const pts = o.pts || [];
      if (pts.length === 1) stroke(pts[0], pts[0], null, o.width, o.color);
      for (let i = 1; i < pts.length; i++) stroke(pts[i - 1], pts[i], null, o.width, o.color);
    }
    for (const o of ops.filter((x) => x.type === "mark" && x.kind !== "highlight")) {
      const y = o.kind === "strike" ? o.y + o.h * 0.42 : o.y + o.h * 0.1;
      stroke([o.x, y], [o.x + o.w, y], null, Math.max(0.8, o.h * 0.07), o.color);
    }
  }
  const edited = await doc.save();
  if (!flatten || !touched.length) return new Blob([edited], { type: "application/pdf" });

  // Flatten edited pages to images so the original (covered) text is permanently gone from the file.
  const lib = await pdfjs();
  const viewDoc = await lib.getDocument({ data: new Uint8Array(edited) }).promise;
  const editedDoc = await PDFDocument.load(edited, { updateMetadata: false });
  const out = await PDFDocument.create();
  for (let i = 0; i < pages.length; i++) {
    if (!touched.includes(i)) {
      const [copy] = await out.copyPages(editedDoc, [i]);
      out.addPage(copy);
      continue;
    }
    progress({ label: `Flattening page ${i + 1}` });
    const pg = await viewDoc.getPage(i + 1);
    const base = pg.getViewport({ scale: 1 });
    const viewport = pg.getViewport({ scale: Math.min(2.5, 4000 / Math.max(base.width, base.height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await pg.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
    const jpg = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.92));
    const img = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
    const np = out.addPage([base.width, base.height]);
    np.drawImage(img, { x: 0, y: 0, width: base.width, height: base.height });
  }
  return new Blob([await out.save()], { type: "application/pdf" });
}

// ---------- Saved signature (pure, unit tested) ----------
// strokes: [{ pts: [[x, y], ...] (PDF points, y up), color: [r,g,b], width }]. Returns a compact signature shifted to the origin, or null.
export function makeSignature(strokes) {
  const list = (strokes || []).filter((s) => Array.isArray(s.pts) && s.pts.length);
  if (!list.length) return null;
  const pad = Math.max(...list.map((s) => s.width || 1)) / 2 + 0.5;
  const all = list.flatMap((s) => s.pts);
  const minX = Math.min(...all.map((p) => p[0])) - pad, minY = Math.min(...all.map((p) => p[1])) - pad;
  const w0 = Math.max(...all.map((p) => p[0])) + pad - minX, h0 = Math.max(...all.map((p) => p[1])) + pad - minY;
  const r = (v) => Math.round(v * 100) / 100;
  return { w0: r(w0), h0: r(h0), strokes: list.map((s) => ({ pts: s.pts.map(([x, y]) => [r(x - minX), r(y - minY)]), color: s.color, width: s.width })) };
}

// Ink operations for a signature placed at (x, y) (bottom-left, PDF points) with width w. Height follows the aspect ratio.
export function signatureInk(sig, { x, y, w }) {
  const s = w / sig.w0;
  return sig.strokes.map((st) => ({ type: "ink", pts: st.pts.map(([u, v]) => [x + u * s, y + v * s]), color: st.color, width: Math.max(0.3, st.width * s) }));
}

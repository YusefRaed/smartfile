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
      } else {
        cur = { text: r.s, x: r.x, y: row.y, size: r.size, width: r.w, font: r.font };
        out.push(cur);
      }
    }
  }
  out.sort((p, q) => q.y - p.y || p.x - q.x);
  return out.map((l, i) => ({ ...l, id: i }));
}

const isRtl = (s) => /[\u0590-\u08FF]/.test(s);

async function textAsImage(doc, text, size, color) {
  const k = 4;
  const font = `${size * k}px Arial, "Segoe UI", sans-serif`;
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

// ---------- Text editor export ----------
// byPage: { [pageIndex]: [ {type:"cover", x,y,w,h,color:[r,g,b]} | {type:"text", x,y,size,text,color:[r,g,b]} ] } in PDF points.
export async function applyEdits(bytes, byPage, { flatten = false, progress = () => {} } = {}) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const touched = [];
  const col = (c) => rgb(c[0] / 255, c[1] / 255, c[2] / 255);
  for (const [key, ops] of Object.entries(byPage)) {
    const idx = Number(key);
    const page = pages[idx];
    if (!page || !ops.length) continue;
    touched.push(idx);
    progress({ label: `Applying edits to page ${idx + 1}` });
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
    for (const o of ops.filter((x) => x.type === "text")) {
      if (!o.text) continue;
      let encodable = true;
      try { font.encodeText(o.text); } catch { encodable = false; }
      if (encodable) page.drawText(o.text, { x: o.x, y: o.y, size: o.size, font, color: col(o.color) });
      else {
        const t = await textAsImage(doc, o.text, o.size, o.color);
        page.drawImage(t.img, { x: o.x, y: o.y - t.below, width: t.w, height: t.h });
      }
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

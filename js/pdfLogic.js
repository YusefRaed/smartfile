// Pure logic for the extra PDF tools (split, page numbers, crop, compare, image decoding). No browser code, so it is easy to test.

// ----- page ranges -----
// "1-5, 6-10, 11-" -> [{from:1,to:5},{from:6,to:10},{from:11,to:total}]. Pages are numbered from 1.
export function parseRanges(text, total) {
  const parts = String(text ?? "").split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { ranges: [], error: "Type the pages you want, for example 1-5, 6-10, 11-20." };
  const ranges = [];
  const noPage = (n) => `Page ${n} does not exist. This PDF has ${total} page${total === 1 ? "" : "s"}.`;
  for (const part of parts) {
    if (/^all$/i.test(part)) { ranges.push({ from: 1, to: total }); continue; }
    const m = part.match(/^(\d*)\s*(?:([-\u2013])\s*(\d*))?$/);
    if (!m || (m[1] === "" && (m[2] === undefined || m[3] === ""))) return { ranges: [], error: `"${part}" is not a page or a range. Use numbers like 3 or 1-5.` };
    const from = m[1] === "" ? 1 : parseInt(m[1], 10);
    const to = m[2] === undefined ? from : m[3] === "" ? total : parseInt(m[3], 10);
    if (from < 1 || to < 1) return { ranges: [], error: "Pages start at 1." };
    if (from > total) return { ranges: [], error: noPage(from) };
    if (to > total) return { ranges: [], error: noPage(to) };
    if (from > to) return { ranges: [], error: `"${part}" goes backwards. Write it as ${to}-${from}.` };
    ranges.push({ from, to });
  }
  return { ranges, error: null };
}

const rangeLabel = (from, to) => (from === to ? `page ${from}` : `pages ${from}-${to}`);
const pageList = (r) => Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from - 1 + i);

// mode: "ranges" (one file per range), "every" (chunks of N pages), "each" (one file per page), "extract" (all ranges into ONE file).
export function splitPlan(mode, total, { text = "", every = 1 } = {}) {
  if (!(total >= 1)) return { files: [], error: "This PDF has no pages." };
  let ranges;
  if (mode === "each") ranges = Array.from({ length: total }, (_, i) => ({ from: i + 1, to: i + 1 }));
  else if (mode === "every") {
    const n = Math.floor(Number(every));
    if (!(n >= 1)) return { files: [], error: "Enter how many pages go in each file (1 or more)." };
    ranges = [];
    for (let s = 1; s <= total; s += n) ranges.push({ from: s, to: Math.min(total, s + n - 1) });
  } else {
    const r = parseRanges(text, total);
    if (r.error) return { files: [], error: r.error };
    ranges = r.ranges;
  }
  if (mode === "extract") {
    const pages = ranges.flatMap(pageList);
    return { files: [{ label: ranges.length === 1 ? rangeLabel(ranges[0].from, ranges[0].to) : "selected-pages", pages }], error: null };
  }
  return { files: ranges.map((r) => ({ label: rangeLabel(r.from, r.to), pages: pageList(r), from: r.from, to: r.to })), error: null };
}

// Cuts are "split after page i+1" marks (0-based i). Returns the 1-based ranges they make.
export function rangesFromCuts(cuts, total) {
  const c = [...new Set(cuts)].filter((i) => i >= 0 && i < total - 1).sort((a, b) => a - b), out = [];
  let from = 1;
  for (const i of c) { out.push({ from, to: i + 1 }); from = i + 2; }
  out.push({ from, to: total });
  return out;
}
export const planFromRanges = (ranges) => ranges.map((r) => ({ label: rangeLabel(r.from, r.to), pages: pageList(r), from: r.from, to: r.to }));

// Pages (0-based) for tools that take one range: "" means every page.
export function pickPages(text, total) {
  if (!String(text || "").trim()) return { pages: Array.from({ length: total }, (_, i) => i), error: null };
  const r = parseRanges(text, total);
  if (r.error) return { pages: [], error: r.error };
  return { pages: [...new Set(r.ranges.flatMap(pageList))].sort((a, b) => a - b), error: null };
}

export const cleanStem = (name) => String(name || "document").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 60) || "document";
export const partFileName = (stem, label, ext = "pdf") => `${stem}-${String(label).replace(/\s+/g, "-")}.${ext}`;

// ----- page numbers -----
export const NUMBER_FORMATS = { n: "1, 2, 3", page_n: "Page 1, Page 2", n_of_total: "1 of 10, 2 of 10", page_n_of_total: "Page 1 of 10" };
export const NUMBER_POSITIONS = ["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right", "top-left"];

export function formatPageNumber(fmt, n, total) {
  switch (fmt) {
    case "page_n": return `Page ${n}`;
    case "n_of_total": return `${n} of ${total}`;
    case "page_n_of_total": return `Page ${n} of ${total}`;
    default: return String(n);
  }
}

// Which pages get a number. A page keeps its real position (page 2 shows 2 even when the cover is skipped); `start` is the number of page 1.
export function numberingPlan(total, { start = 1, skipFirst = false, from = 1, to = total, only = null } = {}) {
  const out = [], pick = only ? new Set(only) : null;
  for (let i = 0; i < total; i++) {
    const pageNo = i + 1;
    if (pick && !pick.has(i)) continue;
    if (skipFirst && i === 0) continue;
    if (pageNo < from || pageNo > to) continue;
    out.push({ index: i, number: start + i });
  }
  return out;
}

// Maps a point of the page AS DISPLAYED (origin bottom-left, rotation applied) to the unrotated page space PDF drawing uses.
export function viewToPage(vx, vy, W, H, rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return { x: W - vy, y: vx, angle: 90 };
    case 180: return { x: W - vx, y: H - vy, angle: 180 };
    case 270: return { x: vy, y: H - vx, angle: 270 };
    default: return { x: vx, y: vy, angle: 0 };
  }
}

// Where to start drawing a text of width textW so it sits at `pos` of the displayed page. W,H = unrotated page size.
export function placeNumber(pos, W, H, rot, textW, size, margin = 28) {
  const turned = (((rot % 360) + 360) % 360) % 180 === 90;
  const VW = turned ? H : W, VH = turned ? W : H;
  const [v, hgt] = String(pos).split("-");
  const vx = hgt === "left" ? margin : hgt === "right" ? VW - margin - textW : (VW - textW) / 2;
  const vy = v === "top" ? VH - margin - size * 0.8 : margin;
  return viewToPage(vx, vy, W, H, rot);
}

// ----- crop -----
// frac = the crop box drawn on the displayed page, as fractions 0..1 from the TOP-LEFT of the display.
// page = { x, y, w, h } of the unrotated page box. Returns the rectangle in PDF space, or null when too small.
export function cropRect(frac, page, rot, minSize = 12) {
  const turned = (((rot % 360) + 360) % 360) % 180 === 90;
  const VW = turned ? page.h : page.w, VH = turned ? page.w : page.h;
  const c = (v) => Math.max(0, Math.min(1, v));
  const x0 = c(frac.x), y0 = c(frac.y), x1 = c(frac.x + frac.w), y1 = c(frac.y + frac.h);
  const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([fx, fy]) => viewToPage(fx * VW, VH - fy * VH, page.w, page.h, rot));
  const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
  const r = { x: page.x + Math.min(...xs), y: page.y + Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  return r.w < minSize || r.h < minSize ? null : r;
}

// ----- compare -----
// Word-level difference of two texts. Very long pages are compared line by line so it stays fast.
export function diffText(a, b, limit = 1500) {
  const split = (s) => String(s || "").split(/\s+/).filter(Boolean);
  let x = split(a), y = split(b);
  if (x.length > limit || y.length > limit) { x = String(a || "").split(/\n+/).filter(Boolean); y = String(b || "").split(/\n+/).filter(Boolean); }
  const n = x.length, m = y.length;
  if (n * m > 4_000_000) {
    const same = x.join(" ") === y.join(" ");
    return { ops: same ? [{ type: "same", text: x.join(" ") }] : [{ type: "del", text: x.join(" ") }, { type: "add", text: y.join(" ") }], added: same ? 0 : m, removed: same ? 0 : n, same };
  }
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = []; let i = 0, j = 0, added = 0, removed = 0;
  const push = (type, text) => { const last = ops[ops.length - 1]; if (last && last.type === type) last.text += " " + text; else ops.push({ type, text }); };
  while (i < n && j < m) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { push("del", x[i]); i++; removed++; }
    else { push("add", y[j]); j++; added++; }
  }
  while (i < n) { push("del", x[i++]); removed++; }
  while (j < m) { push("add", y[j++]); added++; }
  return { ops, added, removed, same: added === 0 && removed === 0 };
}

// Compares two RGBA images of the same size. Returns how many pixels differ and a mask (1 = differs).
export function pixelDiff(a, b, threshold = 48) {
  const len = Math.min(a.length, b.length) / 4;
  const mask = new Uint8Array(len);
  let changed = 0;
  for (let p = 0; p < len; p++) {
    const k = p * 4;
    const d = Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]);
    if (d > threshold) { mask[p] = 1; changed++; }
  }
  return { changed, ratio: len ? changed / len : 0, mask };
}
// A page counts as "changed" when more than this share of its pixels differ (ignores antialiasing noise).
export const CHANGED_RATIO = 0.0005;

// ----- raw PDF image decoding (for "Extract images": non-JPEG pictures come out as PNG) -----
// Undo PNG-style predictors (Predictor >= 10) used by Flate images. Returns the unfiltered bytes.
export function unpredict(data, predictor, colors, bpc, columns) {
  if (!(predictor >= 10)) return data;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8)), row = Math.ceil((colors * bpc * columns) / 8);
  const rows = Math.floor(data.length / (row + 1)), out = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const f = data[r * (row + 1)], src = r * (row + 1) + 1, dst = r * row;
    for (let i = 0; i < row; i++) {
      const x = data[src + i], a = i >= bpp ? out[dst + i - bpp] : 0, b = r ? out[dst - row + i] : 0, c = r && i >= bpp ? out[dst - row + i - bpp] : 0;
      let v = x;
      if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

// info: { width, height, bpc, components (1|3|4), palette (Uint8Array RGB, optional: Indexed), alpha (Uint8Array 8-bit, optional) }
// data: unfiltered sample bytes. Returns RGBA bytes, or null when the layout is not supported.
export function samplesToRgba(info, data) {
  const { width: w, height: h, bpc = 8, components: n = 3, palette, alpha } = info;
  if (![1, 2, 4, 8].includes(bpc) || ![1, 3, 4].includes(n) || (bpc !== 8 && n !== 1)) return null;
  const row = Math.ceil((n * bpc * w) / 8);
  if (data.length < row * h) return null;
  const out = new Uint8ClampedArray(w * h * 4), max = (1 << bpc) - 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    let r, g, b;
    if (n === 1) {
      const bit = x * bpc, v = bpc === 8 ? data[y * row + x] : (data[y * row + (bit >> 3)] >> (8 - bpc - (bit & 7))) & max;
      if (palette) { r = palette[v * 3]; g = palette[v * 3 + 1]; b = palette[v * 3 + 2]; } else r = g = b = bpc === 8 ? v : Math.round((v * 255) / max);
    } else if (n === 3) { const i = y * row + x * 3; r = data[i]; g = data[i + 1]; b = data[i + 2]; }
    else { const i = y * row + x * 4, k = data[i + 3]; r = (data[i] * k) / 255; g = (data[i + 1] * k) / 255; b = (data[i + 2] * k) / 255; }
    out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = alpha ? alpha[y * w + x] ?? 255 : 255;
  }
  return out;
}

export const imageExt = (mime) => (mime === "image/jpeg" ? "jpg" : "png");

// ----- text that an earlier edit covered -----
// When SmartFile edits a line it paints over the old text and draws the new text on top, so the old text is still inside the file.
// applyEdits records each covered rectangle with the text that now sits on it: marks = [[x, y, w, h, [newTexts]], ...] (PDF units).
// When the file is opened again, this drops the hidden old text so only what you can see is editable.
export function dropCoveredText(items, marks) {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  let list = items.slice();
  for (let m = (marks || []).length - 1; m >= 0; m--) {
    const [x, y, w, h, ts = []] = marks[m];
    const inside = (it) => it.transform && it.transform[4] >= x - 3 && it.transform[4] <= x + w + 3 && it.transform[5] >= y - 3 && it.transform[5] <= y + h + 3;
    const idx = [];
    list.forEach((it, i) => { if (inside(it) && norm(it.str) !== "") idx.push(i); });
    if (!idx.length) continue;
    if (!ts.length) { list = list.filter((_, i) => !idx.includes(i)); continue; }
    const keep = new Set();
    for (const t of ts.map(norm)) { const i = idx.find((k) => !keep.has(k) && norm(list[k].str) === t); if (i !== undefined) keep.add(i); }
    if (!keep.size) continue; // the new text was not recognised: leave this area alone rather than lose text
    list = list.filter((_, i) => !idx.includes(i) || keep.has(i));
  }
  return list;
}

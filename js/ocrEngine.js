// Page clean-up before OCR. The cleaned picture is only used for reading; the output
// PDF keeps the original page.

const gray = (d, n) => {
  const g = new Uint8ClampedArray(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
};

// Separable max or box filter on a small grayscale image.
function filter(src, w, h, r, kind) {
  const tmp = new Float32Array(w * h), out = new Uint8ClampedArray(w * h);
  const run = (get, set, len, cross) => {
    for (let c = 0; c < cross; c++) for (let p = 0; p < len; p++) {
      let acc = kind === "max" ? 0 : 0, cnt = 0;
      for (let k = Math.max(0, p - r); k <= Math.min(len - 1, p + r); k++) {
        const v = get(c, k);
        if (kind === "max") { if (v > acc) acc = v; } else { acc += v; cnt++; }
      }
      set(c, p, kind === "max" ? acc : acc / cnt);
    }
  };
  run((y, x) => src[y * w + x], (y, x, v) => (tmp[y * w + x] = v), w, h);
  run((x, y) => tmp[y * w + x], (x, y, v) => (out[y * w + x] = v), h, w);
  return out;
}

// Removes shadows and uneven lighting, flips light-on-dark pages and stretches contrast.
export function prepareForOcr(src) {
  const w = src.width, h = src.height;
  const full = src.getContext("2d").getImageData(0, 0, w, h);
  const g = gray(full.data, w * h);

  const k = Math.max(4, Math.round(Math.max(w, h) / 320));
  const sw = Math.ceil(w / k), sh = Math.ceil(h / k);
  const small = document.createElement("canvas");
  small.width = sw; small.height = sh;
  const sctx = small.getContext("2d");
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(src, 0, 0, sw, sh);
  let sg = gray(sctx.getImageData(0, 0, sw, sh).data, sw * sh);

  let mean = 0;
  for (let i = 0; i < sg.length; i++) mean += sg[i];
  const invert = mean / sg.length < 110;
  if (invert) { for (let i = 0; i < g.length; i++) g[i] = 255 - g[i]; sg = sg.map((v) => 255 - v); }

  // Paper brightness estimate: ignore dark ink (max filter), then smooth.
  const bgSmall = filter(filter(sg, sw, sh, 3, "max"), sw, sh, 3, "box");
  const bgImg = sctx.createImageData(sw, sh);
  for (let i = 0; i < bgSmall.length; i++) bgImg.data.set([bgSmall[i], bgSmall[i], bgSmall[i], 255], i * 4);
  sctx.putImageData(bgImg, 0, 0);
  const bigBg = document.createElement("canvas");
  bigBg.width = w; bigBg.height = h;
  const bctx = bigBg.getContext("2d");
  bctx.imageSmoothingQuality = "high";
  bctx.drawImage(small, 0, 0, w, h);
  const bg = bctx.getImageData(0, 0, w, h).data;

  const hist = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) {
    const b = Math.max(bg[i * 4], 40);
    const v = Math.min(255, (g[i] * 255) / b) | 0;
    g[i] = v; hist[v]++;
  }
  let lo = 0, acc = 0;
  while (lo < 200 && (acc += hist[lo]) < g.length * 0.005) lo++;
  const span = Math.max(60, 235 - lo);
  const out = full;
  for (let i = 0; i < g.length; i++) {
    const v = Math.max(0, Math.min(255, ((g[i] - lo) * 255) / span)) | 0;
    out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = v;
    out.data[i * 4 + 3] = 255;
  }
  const res = document.createElement("canvas");
  res.width = w; res.height = h;
  res.getContext("2d").putImageData(out, 0, 0);
  return res;
}

// Lines of recognised words, in reading order, with pixel boxes.
export function collectLines(data) {
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const words = (l.words || []).filter((w) => w.text?.trim()).map((w) => ({ text: w.text.replace(/[\u200e\u200f\u202a-\u202e]/g, ""), bbox: w.bbox }));
    if (words.length) lines.push({ text: l.text.replace(/[\u200e\u200f\u202a-\u202e]/g, "").trim(), bbox: l.bbox, words });
  }
  return lines;
}

// Text for Word: wrapped lines are joined, short lines keep their own paragraph.
export function paragraphsFromLines(lines) {
  const widest = Math.max(1, ...lines.map((l) => l.bbox.x1 - l.bbox.x0));
  const paras = [];
  let prevFull = false;
  for (const l of lines) {
    if (prevFull && paras.length) paras[paras.length - 1].text += " " + l.text;
    else paras.push({ text: l.text, size: 11 });
    prevFull = l.bbox.x1 - l.bbox.x0 > widest * 0.88;
  }
  return paras;
}

// PDF viewers expect Arabic stored left-to-right as drawn, and turn it back when you copy or search.
const ARABIC = /([\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]+)/;
const toVisual = (t) => (ARABIC.test(t) ? t.split(ARABIC).reverse().map((r, i, a) => (ARABIC.test(r) && ARABIC.exec(r)[0] === r ? [...r].reverse().join("") : r)).join("") : t);

// Invisible, searchable text in correct reading order (Tesseract's own PDF text is stored
// back to front for Arabic). Every word is placed on its box; letters are kept in logical order.
export function addTextLayer(lib, pdf, page, lines, sx, sy, x0, y0, pageH) {
  const { PDFName, PDFString, PDFHexString } = lib;
  const ctx = pdf.context;
  const cids = new Map();
  const cid = (ch) => { if (!cids.has(ch)) cids.set(ch, cids.size + 1); return cids.get(ch); };
  const hex = (n) => n.toString(16).padStart(4, "0");
  const uni = (ch) => [...ch].map((c) => hex(c.codePointAt(0) > 0xffff ? 0xfffd : c.codePointAt(0))).join("");
  let ops = "q BT 3 Tr\n";
  for (const l of lines) for (const w of l.words) {
    const chars = [...toVisual(w.text)];
    const h = Math.max(1, (w.bbox.y1 - w.bbox.y0) * sy), width = Math.max(1, (w.bbox.x1 - w.bbox.x0) * sx);
    const size = h * 0.9, tz = (width / (chars.length * 0.5 * size)) * 100;
    const run = chars.map((c) => hex(cid(c))).join("");
    ops += `/OCRF ${size.toFixed(2)} Tf ${tz.toFixed(1)} Tz 1 0 0 1 ${(x0 + w.bbox.x0 * sx).toFixed(2)} ${(y0 + pageH - w.bbox.y1 * sy + h * 0.2).toFixed(2)} Tm <${run}> Tj\n`;
  }
  ops += "ET Q";
  let cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n";
  const entries = [...cids];
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    cmap += `${part.length} beginbfchar\n${part.map(([ch, id]) => `<${hex(id)}> <${uni(ch)}>`).join("\n")}\nendbfchar\n`;
  }
  cmap += "endcmap CMapName currentdict /CMap defineresource pop end end";
  const toUni = ctx.register(ctx.stream(cmap));
  const desc = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: "OCRInvisible", Flags: 4, FontBBox: [0, -200, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 }));
  const cidFont = ctx.register(ctx.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "OCRInvisible", CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }, FontDescriptor: desc, DW: 500, CIDToGIDMap: "Identity" }));
  const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: "OCRInvisible", Encoding: "Identity-H", DescendantFonts: [cidFont], ToUnicode: toUni }));
  page.node.setFontDictionary(PDFName.of("OCRF"), font);
  page.pushOperators(); // ensure Contents is an array before appending
  const stream = ctx.register(ctx.stream(ops));
  page.node.addContentStream(stream);
}

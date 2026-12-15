import { prepareForOcr, collectLines, paragraphsFromLines, addTextLayer } from "./ocrEngine.js";
import { LEVELS } from "./config.js";
import { fitToTarget } from "./targetSize.js";
import { buildImagesPdf } from "./imagePdf.js";
import { AppError, fmtBytes, h, loadScript } from "./util.js";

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
  if (ext === "png") {
    const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (sig[0] !== 0x89 || sig[1] !== 0x50 || sig[2] !== 0x4e || sig[3] !== 0x47) throw new AppError("This is not a valid PNG file.");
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

const isPngBytes = (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
async function flattenPng(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bmp.width, bmp.height), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, bmp.width, bmp.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return canvas.convertToBlob({ type: "image/png" });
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

// Some PDFs wrap the picture data in extra text-style encodings (ASCII85 / hex) or a second zip layer.
export function ascii85Decode(bytes) {
  const out = new Uint8Array(Math.ceil(bytes.length * 0.8) + 8);
  let n = 0;
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x7e) break;
    if (c <= 32) continue;
    if (c === 0x7a && count === 0) {
      n += 4;
      continue;
    }
    tuple = tuple * 85 + (c - 33);
    if (++count === 5) {
      out[n++] = (tuple >>> 24) & 255;
      out[n++] = (tuple >>> 16) & 255;
      out[n++] = (tuple >>> 8) & 255;
      out[n++] = tuple & 255;
      tuple = 0;
      count = 0;
    }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) tuple = tuple * 85 + 84;
    const keep = count - 1;
    const word = [(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255];
    for (let i = 0; i < keep; i++) out[n++] = word[i];
  }
  return out.slice(0, n);
}

export function asciiHexDecode(bytes) {
  const out = new Uint8Array(Math.ceil(bytes.length / 2));
  let n = 0;
  let high = -1;
  for (const c of bytes) {
    if (c === 0x3e) break;
    const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (v < 0) continue;
    if (high < 0) high = v;
    else {
      out[n++] = high * 16 + v;
      high = -1;
    }
  }
  if (high >= 0) out[n++] = high * 16;
  return out.slice(0, n);
}

async function decodeWrappers(bytes, filters) {
  let data = bytes;
  for (const f of filters) {
    if (f === "/ASCII85Decode" || f === "/A85") data = ascii85Decode(data);
    else if (f === "/ASCIIHexDecode" || f === "/AHx") data = asciiHexDecode(data);
    else if (f === "/FlateDecode" || f === "/Fl") data = await inflate(data);
    else return null;
  }
  return data;
}

// ---- PDF compression -------------------------------------------------------
// What changed compared with the first version (and why):
//  1. A PDF may write an image filter as a name (/Filter /DCTDecode) OR as a list
//     (/Filter [/DCTDecode]). Scanner apps such as CamScanner use the list form,
//     and the old code only understood the name form, so it skipped every image.
//  2. Images are now shrunk to a target resolution (dpi) based on the page they
//     are printed on, instead of one fixed pixel size for every image.
//  3. Identical images that appear many times (logos, watermarks) are stored once.
//  4. Images we cannot re-encode safely (CMYK, indexed, with a Decode array) are left alone.

function nameList(ctx, PDFName, PDFArray, value) {
  const v = ctx.lookup(value);
  if (v instanceof PDFName) return [v.asString()];
  if (v instanceof PDFArray) return v.asArray().map((x) => ctx.lookup(x)).filter((x) => x instanceof PDFName).map((x) => x.asString());
  return [];
}

// The colour model of an image: "rgb", "gray" or null (= do not touch it).
function colourKind(ctx, lib, d) {
  const { PDFName, PDFArray, PDFNumber } = lib;
  const cs = ctx.lookup(d.get(PDFName.of("ColorSpace")));
  if (cs instanceof PDFName) {
    const n = cs.asString();
    if (n === "/DeviceRGB" || n === "/CalRGB") return "rgb";
    if (n === "/DeviceGray" || n === "/CalGray") return "gray";
    return null;
  }
  if (cs instanceof PDFArray) {
    const items = cs.asArray().map((x) => ctx.lookup(x));
    const first = items[0] instanceof PDFName ? items[0].asString() : "";
    if (first === "/ICCBased") {
      const stream = items[1];
      const n = stream?.dict?.get(PDFName.of("N"));
      const comps = n instanceof PDFNumber ? n.asNumber() : 0;
      return comps === 3 ? "rgb" : comps === 1 ? "gray" : null;
    }
    if (first === "/CalRGB") return "rgb";
    if (first === "/CalGray") return "gray";
  }
  return null;
}

// Finds every image that is drawn on a page, and how big that page is.
function mapImages(doc, lib) {
  const { PDFName, PDFDict, PDFRef } = lib;
  const ctx = doc.context;
  const N = (s) => PDFName.of(s);
  const found = new Map(); // "12 0 R" -> { pts, slots: [{ xo, key }] }
  const walk = (resources, pts, seen, depth) => {
    const xo = resources && ctx.lookupMaybe(resources.get(N("XObject")), PDFDict);
    if (!xo) return;
    for (const [key, val] of xo.entries()) {
      if (!(val instanceof PDFRef)) continue;
      const obj = ctx.lookup(val);
      const kind = obj?.dict?.get(N("Subtype"));
      if (kind === N("Image")) {
        const info = found.get(val.tag) || { ref: val, pts: 0, slots: [] };
        info.pts = Math.max(info.pts, pts);
        if (!info.slots.some((s) => s.xo === xo && s.key === key)) info.slots.push({ xo, key });
        found.set(val.tag, info);
      } else if (kind === N("Form") && depth < 3 && !seen.has(val.tag)) {
        seen.add(val.tag);
        walk(ctx.lookupMaybe(obj.dict.get(N("Resources")), PDFDict), pts, seen, depth + 1);
      }
    }
  };
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    walk(page.node.Resources(), Math.max(width, height), new Set(), 0);
  }
  return found;
}

function referencedTags(doc, lib) {
  const { PDFArray, PDFDict, PDFRef } = lib;
  const tags = new Set();
  const visit = (o, depth) => {
    if (!o || depth > 10) return;
    if (o instanceof PDFRef) tags.add(o.tag);
    else if (o instanceof PDFArray) o.asArray().forEach((x) => visit(x, depth + 1));
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) visit(v, depth + 1);
    else if (o.dict instanceof PDFDict) visit(o.dict, depth + 1);
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) visit(o, 0);
  tags.add(doc.context.trailerInfo.Root?.tag);
  return tags;
}

async function fingerprint(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function compressPdf(file, level, progress = noop) {
  await loadScript("pdf-lib.min.js");
  const lib = PDFLib;
  const { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFArray } = lib;
  const { quality, maxDim, dpi } = typeof level === "object" ? level : LEVELS[level];
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(String(e?.message)) || e?.constructor?.name === "EncryptedPDFError") throw new AppError("Password-protected PDFs are not supported.");
    throw e;
  }
  const ctx = doc.context;
  const N = (s) => PDFName.of(s);
  const used = mapImages(doc, lib);

  // 1. Every image stream in the file.
  const all = [...ctx.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image"));

  // 2. Store identical images once (only when they sit on pages we could trace).
  const groups = new Map();
  for (const [ref, obj] of all) {
    const d = obj.dict;
    if (!used.has(ref.tag) || d.get(N("SMask")) || d.get(N("Mask")) || d.get(N("ImageMask"))) continue;
    const print = await fingerprint(obj.contents);
    if (!print) break;
    const key = [print, obj.contents.length, d.get(N("Width")), d.get(N("Height")), d.get(N("ColorSpace"))?.toString?.(), d.get(N("BitsPerComponent")), nameList(ctx, PDFName, PDFArray, d.get(N("Filter"))).join()].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ref);
  }
  let removed = 0;
  const duplicates = [];
  for (const refs of groups.values()) {
    if (refs.length < 2) continue;
    const keep = used.get(refs[0].tag);
    for (const dup of refs.slice(1)) {
      const info = used.get(dup.tag);
      keep.pts = Math.max(keep.pts, info.pts);
      for (const slot of info.slots) slot.xo.set(slot.key, refs[0]);
      duplicates.push(dup);
    }
  }
  if (duplicates.length) {
    const still = referencedTags(doc, lib);
    for (const dup of duplicates) {
      if (!still.has(dup.tag)) {
        ctx.delete(dup);
        removed++;
      }
    }
  }

  // 3. Re-encode what is left.
  const images = [...ctx.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N("Subtype")) === N("Image"));
  let done = 0;
  let shrunk = 0;
  for (const [ref, obj] of images) {
    progress({ label: `Optimising image ${++done} of ${images.length}`, fraction: done / images.length });
    try {
      const d = obj.dict;
      if (d.get(N("ImageMask")) || d.get(N("Mask")) || d.get(N("Decode"))) continue;
      const filters = nameList(ctx, PDFName, PDFArray, d.get(N("Filter")));
      const width = ctx.lookup(d.get(N("Width")))?.asNumber();
      const height = ctx.lookup(d.get(N("Height")))?.asNumber();
      if (!width || !height || obj.contents.length < 20000) continue;
      const kind = colourKind(ctx, lib, d);
      if (!kind) continue;
      const info = used.get(ref.tag);
      const target = info ? Math.max(500, Math.round((info.pts / 72) * dpi)) : maxDim;
      const opts = { quality, maxDim: target, jpeg: true };
      let encoded = null;
      const last = filters[filters.length - 1];
      const data = filters.length > 1 ? await decodeWrappers(obj.contents, filters.slice(0, -1)) : obj.contents;
      if (!data) continue;
      if (last === "/DCTDecode") {
        encoded = await reencode(data, "image/jpeg", opts);
      } else if (last === "/FlateDecode" && width * height >= 150000 && ctx.lookup(d.get(N("BitsPerComponent")))?.asNumber() === 8) {
        let raw = await inflate(data);
        let parms = ctx.lookup(d.get(N("DecodeParms")));
        if (parms instanceof PDFArray) parms = ctx.lookup(parms.asArray()[filters.length - 1]);
        const predictor = parms instanceof PDFDict ? ctx.lookup(parms.get(N("Predictor")))?.asNumber() ?? 1 : 1;
        let comps = kind === "gray" ? 1 : 3;
        if (predictor >= 10) raw = unpredictPng(raw, width * comps, comps);
        else if (predictor !== 1) continue;
        if (raw.length < width * height * comps) continue;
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
        encoded = await reencode(new Uint8Array(await png.arrayBuffer()), "image/png", opts);
      }
      if (!encoded || encoded.blob.size >= obj.contents.length * 0.92) continue;
      const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
      const dict = ctx.obj({ Type: "XObject", Subtype: "Image", Width: encoded.w, Height: encoded.h, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" });
      const smask = d.get(N("SMask"));
      if (smask) dict.set(N("SMask"), smask);
      ctx.assign(ref, PDFRawStream.of(dict, bytes));
      shrunk++;
    } catch {
      /* keep the original image */
    }
  }
  const blob = new Blob([await doc.save({ useObjectStreams: true })], { type: "application/pdf" });
  blob.compressInfo = { images: images.length, shrunk, duplicatesRemoved: removed };
  return blob;
}

// ---- Word / Excel compression ----------------------------------------------
// Pictures inside .docx and .xlsx files live in a "media" folder. We
//  1. find how big each picture is printed (so we only keep the pixels that matter),
//  2. shrink it to the chosen dpi,
//  3. turn big photo-like PNG pictures into JPEG (and fix the file's own bookkeeping).

const EMU_PER_INCH = 914400;

function resolvePart(partPath, target) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = partPath.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

// For each picture file: the largest size (in inches) it is shown at, or nothing if unknown.
async function printedSizes(zip) {
  const sizes = new Map();
  const parts = Object.keys(zip.files).filter((n) => /^(word\/(document|header\d*|footer\d*|footnotes|endnotes)|xl\/drawings\/drawing\d+)\.xml$/.test(n));
  for (const part of parts) {
    const dir = part.slice(0, part.lastIndexOf("/") + 1);
    const relsFile = zip.file(`${dir}_rels/${part.slice(dir.length)}.rels`);
    if (!relsFile) continue;
    const rels = new Map();
    for (const m of (await relsFile.async("string")).matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
      if (id && target && !/TargetMode="External"/.test(m[0])) rels.set(id, resolvePart(part, target));
    }
    const xml = await zip.file(part).async("string");
    for (const block of xml.matchAll(/<(w:drawing|xdr:pic|pic:pic)\b[\s\S]*?<\/\1>/g)) {
      const ext = /<(?:wp:extent|a:ext)\s+cx="(\d+)"\s+cy="(\d+)"/.exec(block[0]);
      if (!ext) continue;
      const inches = Math.max(+ext[1], +ext[2]) / EMU_PER_INCH;
      for (const e of block[0].matchAll(/r:embed="([^"]+)"/g)) {
        const path = rels.get(e[1]);
        if (path) sizes.set(path, Math.max(sizes.get(path) || 0, inches));
      }
    }
  }
  return sizes;
}

async function hasTransparencyOrFlatColours(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const scale = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const data = ctx.getImageData(0, 0, w, h).data;
  const colours = new Set();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 255) return true;
    colours.add((data[i] >> 3) * 1024 + (data[i + 1] >> 3) * 32 + (data[i + 2] >> 3));
  }
  return colours.size < 1500; // few colours = a logo, chart or screenshot: keep it lossless
}

export async function compressOffice(file, level, progress = noop) {
  await loadScript("jszip.min.js");
  const { quality, maxDim, dpi } = typeof level === "object" ? level : LEVELS[level];
  const zip = await JSZip.loadAsync(file);
  const media = Object.keys(zip.files).filter((n) => /\/media\/.+\.(jpe?g|png)$/i.test(n));
  const printed = await printedSizes(zip);
  const renamed = new Map();
  let done = 0;
  for (const name of media) {
    progress({ label: `Optimising image ${++done} of ${media.length}`, fraction: done / media.length });
    try {
      const bytes = await zip.file(name).async("uint8array");
      const isJpeg = /\.jpe?g$/i.test(name);
      const inches = printed.get(name);
      const target = inches ? Math.max(400, Math.round(inches * dpi)) : maxDim;
      const out = await reencode(bytes, isJpeg ? "image/jpeg" : "image/png", { quality, maxDim: target, jpeg: isJpeg });
      let best = out.blob.size < bytes.length ? out.blob : null;
      let newName = name;
      if (!isJpeg && bytes.length > 150000) {
        const flat = await hasTransparencyOrFlatColours(bytes);
        if (!flat) {
          const asJpeg = await reencode(bytes, "image/png", { quality, maxDim: target, jpeg: true });
          if (asJpeg.blob.size < (best?.size ?? bytes.length) * 0.6) {
            best = asJpeg.blob;
            newName = name.replace(/\.png$/i, ".jpeg");
          }
        }
      }
      if (!best) continue;
      if (newName !== name) {
        zip.remove(name);
        renamed.set(name, newName);
      }
      zip.file(newName, await best.arrayBuffer(), { createFolders: false });
    } catch {
      /* keep the original image */
    }
  }
  if (renamed.size) {
    for (const part of Object.keys(zip.files).filter((n) => n.endsWith(".rels"))) {
      let xml = await zip.file(part).async("string");
      let changed = false;
      for (const [from, to] of renamed) {
        const a = from.split("/").pop();
        const b = to.split("/").pop();
        if (xml.includes(`media/${a}"`)) {
          xml = xml.split(`media/${a}"`).join(`media/${b}"`);
          changed = true;
        }
      }
      if (changed) zip.file(part, xml, { createFolders: false });
    }
    const ctFile = zip.file("[Content_Types].xml");
    if (ctFile) {
      const ct = await ctFile.async("string");
      if (!/Extension="jpe?g"/i.test(ct)) zip.file("[Content_Types].xml", ct.replace(/(<Types\b[^>]*>)/, '$1<Default Extension="jpeg" ContentType="image/jpeg"/>'), { createFolders: false });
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

// Turns one or many JPG files into one PDF (one page per picture, in the given order).
// The JPG data is kept as it is. Only if the PDF would be bigger than the plan allows, the pictures are shrunk once and retried.
export async function jpgToPdf(files, progress = noop, { maxBytes = Infinity } = {}) {
  const list = Array.isArray(files) ? files : [files];
  await loadScript("pdf-lib.min.js");
  const read = async (shrink) => {
    const items = [];
    let i = 0;
    for (const f of list) {
      progress({ label: `${shrink ? "Reducing" : "Reading"} image ${++i} of ${list.length}`, fraction: (i / list.length) * 0.8 });
      let bytes = new Uint8Array(await f.arrayBuffer());
      if (isPngBytes(bytes)) {
        // PNG: transparent areas become white; the picture is stored as a lossless PNG.
        try { bytes = new Uint8Array(await (await flattenPng(bytes)).arrayBuffer()); } catch { throw new AppError(`"${f.name}" is not a valid PNG file.`); }
      }
      if (shrink) {
        try {
          const small = new Uint8Array(await (await reencode(bytes, isPngBytes(bytes) ? "image/png" : "image/jpeg", { quality: 0.8, maxDim: 2000, jpeg: true })).blob.arrayBuffer());
          if (small.length < bytes.length) bytes = small;
        } catch { /* keep the original picture */ }
      }
      items.push({ bytes, name: f.name });
    }
    return items;
  };
  const build = async (shrink) => {
    const items = await read(shrink);
    progress({ label: "Creating PDF", fraction: 0.9 });
    try {
      return await buildImagesPdf(PDFLib, items);
    } catch (e) {
      throw new AppError(e.message);
    }
  };
  let out = await build(false);
  let shrunk = false;
  if (out.length > maxBytes) {
    out = await build(true);
    shrunk = true;
    if (out.length > maxBytes) throw new AppError(`The PDF would be ${(out.length / MB).toFixed(1)} MB, more than your ${Math.floor(maxBytes / MB)} MB limit. Remove some pictures.`);
  }
  const blob = new Blob([out], { type: "application/pdf" });
  blob.shrunk = shrunk;
  return blob;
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

const OCR_DPI = 300;
const pools = new Map();
const maxWorkers = () => Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
// Any Arabic choice also loads English, because Arabic documents nearly always contain Latin words and numbers.
const ocrLangs = (lang) => {
  const l = lang.split("+");
  return l.includes("ara") ? ["ara", ...l.filter((x) => x !== "ara"), ...(l.includes("eng") ? [] : ["eng"])] : l;
};

export async function ocrWorkers(lang, n) {
  await loadScript("tesseract/tesseract.min.js");
  const langs = ocrLangs(lang), key = langs.join("+");
  const pool = pools.get(key) || [];
  pools.set(key, pool);
  const base = new URL("../libs/tesseract/", import.meta.url).href;
  while (pool.length < n) {
    pool.push(Tesseract.createWorker(langs, 1, { workerPath: base + "worker.min.js", corePath: base, langPath: base + "lang", gzip: true, workerBlobURL: false })
      .then(async (w) => { await w.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: String(OCR_DPI) }); return w; }));
  }
  try { return await Promise.all(pool.slice(0, n)); } catch (e) { pools.delete(key); throw e; }
}
export const ocrWorker = async (lang) => (await ocrWorkers(lang, 1))[0];
export async function terminateWorkers() {
  for (const pool of pools.values()) for (const p of pool) (await p).terminate();
  pools.clear();
}

// Reads the given pages in parallel. Each page is drawn at 300 dpi and cleaned first.
async function recognizePages(src, indices, lang, handle, progress, label) {
  const workers = await ocrWorkers(lang, Math.min(indices.length, maxWorkers()));
  const results = new Map();
  let next = 0, done = 0;
  await Promise.all(workers.map(async (worker) => {
    while (next < indices.length) {
      const i = indices[next++];
      const page = await src.getPage(i);
      const { canvas, size } = await renderPage(page, OCR_DPI);
      const prepared = prepareForOcr(canvas);
      results.set(i, await handle(worker, { page, canvas, prepared, size, i }));
      progress({ label: `${label} ${++done} of ${indices.length}`, fraction: done / indices.length });
    }
  }));
  return results;
}

const pageText = async (page) => (await page.getTextContent()).items.map((t) => t.str).join("").trim();

export async function ocrPdf(file, lang, maxPages, progress = noop) {
  await loadScript("pdf-lib.min.js");
  const src = await openPdf(file);
  if (src.numPages > maxPages) throw new AppError(`This PDF has ${src.numPages} pages. OCR is limited to ${maxPages} pages on your plan.`);
  const { PDFDocument } = PDFLib;
  const original = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true });
  const needs = [];
  for (let i = 1; i <= src.numPages; i++) if ((await pageText(await src.getPage(i))).length <= 20) needs.push(i);

  const results = needs.length ? await recognizePages(src, needs, lang, async (worker, { page, canvas, prepared, size, i }) => {
    const { data } = await worker.recognize(prepared, {}, { blocks: true, text: true });
    const op = original.getPage(i - 1), mb = op.getMediaBox(), v = page.view;
    // Normal pages keep their original content; only an invisible text layer is added.
    const fast = page.rotate === 0 && op.getRotation().angle === 0 && Math.abs(v[0] - mb.x) < 1 && Math.abs(v[1] - mb.y) < 1 && Math.abs(v[2] - v[0] - mb.width) < 1 && Math.abs(v[3] - v[1] - mb.height) < 1;
    const jpg = fast ? null : new Uint8Array(await (await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85))).arrayBuffer());
    return { lines: collectLines(data), fast, jpg, size, mb, cw: canvas.width, ch: canvas.height };
  }, progress, "OCR page") : new Map();

  const out = await PDFDocument.create();
  let recognised = 0;
  for (let i = 1; i <= src.numPages; i++) {
    const r = results.get(i);
    if (!r) { const [copy] = await out.copyPages(original, [i - 1]); out.addPage(copy); continue; }
    let page;
    if (r.fast) {
      const [copy] = await out.copyPages(original, [i - 1]);
      page = out.addPage(copy);
      addTextLayer(PDFLib, out, page, r.lines, r.mb.width / r.cw, r.mb.height / r.ch, r.mb.x, r.mb.y, r.mb.height);
    } else {
      page = out.addPage(r.size);
      page.drawImage(await out.embedJpg(r.jpg), { x: 0, y: 0, width: r.size[0], height: r.size[1] });
      addTextLayer(PDFLib, out, page, r.lines, r.size[0] / r.cw, r.size[1] / r.ch, 0, 0, r.size[1]);
    }
    recognised++;
  }
  progress({ label: "Saving", fraction: 1 });
  const skipped = src.numPages - recognised;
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
const AR = "[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFF]";
const ARABIC_RUN = new RegExp(`(${AR}+(?:[\\s.,:;!?()"'\\-\\u060C\\u061B\\u061F0-9\\u0660-\\u0669]*${AR}+)*)`);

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
      // Direction follows the first letter; Arabic stretches become their own right-to-left runs.
      const rtl = /[A-Za-z\u0590-\u08FF\uFB1D-\uFEFF]/.exec(p.text)?.[0].search(/[A-Za-z]/) === -1;
      const runs = p.text.split(ARABIC_RUN).map((t, k) => {
        if (!t) return "";
        const ar = k % 2 === 1;
        return `<w:r><w:rPr>${heading ? "<w:b/><w:bCs/>" : ""}${ar ? '<w:rFonts w:cs="Arial"/><w:rtl/>' : ""}<w:sz w:val="${half}"/><w:szCs w:val="${half}"/>${ar ? '<w:lang w:bidi="ar-SA"/>' : ""}</w:rPr><w:t xml:space="preserve">${xmlEscape(t)}</w:t></w:r>`;
      }).join("");
      body += `<w:p><w:pPr>${rtl ? "<w:bidi/>" : ""}<w:spacing w:after="120"/></w:pPr>${runs}</w:p>`;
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
  const pages = new Array(src.numPages), needs = [];
  for (let i = 1; i <= src.numPages; i++) {
    progress({ label: `Reading page ${i} of ${src.numPages}`, fraction: (i - 1) / src.numPages });
    const paras = pageParagraphs((await (await src.getPage(i)).getTextContent()).items);
    if (paras.map((p) => p.text).join("").length < 20) needs.push(i); else pages[i - 1] = paras;
  }
  if (needs.length) {
    const texts = await recognizePages(src, needs, lang, async (worker, { prepared }) => {
      const { data } = await worker.recognize(prepared, {}, { blocks: true, text: true });
      const lines = collectLines(data);
      return lines.length ? paragraphsFromLines(lines) : data.text.split(/\n\s*\n/).map((t) => ({ text: t.replace(/\s*\n\s*/g, " ").trim(), size: 11 })).filter((p) => p.text);
    }, progress, "Scanned page");
    for (const [i, paras] of texts) pages[i - 1] = paras;
  }
  if (!pages.flat().length) throw new AppError("No text could be found in this PDF.");
  return { blob: await buildDocx(pages), note: needs.length ? `Converted. ${needs.length} scanned page(s) were read with OCR.` : "Converted successfully (text only, layout is simplified)." };
}

export async function run(op, file, { level = "medium", lang = "eng", maxOcrPages = 10, maxBytes = Infinity, targetBytes = 0 } = {}, progress = noop) {
  if (op === "jpg_to_pdf") {
    const count = Array.isArray(file) ? file.length : 1;
    const blob = await jpgToPdf(file, progress, { maxBytes });
    const note = count > 1 ? `Created a ${count}-page PDF from ${count} pictures.${blob.shrunk ? " Pictures were reduced to fit your size limit." : ""}` : "Converted successfully.";
    return { blob, note };
  }
  const ext = file.name.split(".").pop().toLowerCase();
  if (op === "compress" && targetBytes > 0) {
    const fn = ext === "pdf" ? compressPdf : compressOffice;
    const r = await fitToTarget(file.size, targetBytes, level, (params, i) => fn(file, params, (s) => progress({ ...s, label: `Try ${i + 1}: ${s?.label || "compressing"}` })), (i, n) => progress({ label: `Trying setting ${i} of ${n}...`, fraction: (i - 1) / n }));
    if (r.already) return { blob: file.slice(0, file.size, file.type), note: `Your file is already under ${fmtBytes(targetBytes)}, so it was left as it is.` };
    if (!r.blob || r.blob.size >= file.size) return { blob: file.slice(0, file.size, file.type), note: "This file cannot be made smaller." };
    return { blob: r.blob, note: r.fits ? `Compressed to ${fmtBytes(r.blob.size)} (target ${fmtBytes(targetBytes)}).` : `Could not reach ${fmtBytes(targetBytes)}. This is the smallest possible: ${fmtBytes(r.blob.size)}.` };
  }
  if (op === "compress") {
    const blob = ext === "pdf" ? await compressPdf(file, level, progress) : await compressOffice(file, level, progress);
    if (blob.size >= file.size) return { blob: file.slice(0, file.size, file.type), note: "File is already well optimised." };
    const extra = blob.compressInfo?.duplicatesRemoved ? ` ${blob.compressInfo.duplicatesRemoved} repeated image(s) stored once.` : "";
    return { blob, note: `Compressed ${Math.max(0, 100 - Math.round((blob.size * 100) / file.size))}% smaller.${extra}` };
  }
  if (op === "word_to_pdf") return { blob: await wordToPdf(file, progress), note: "Converted successfully." };
  if (op === "excel_to_pdf") return { blob: await excelToPdf(file, progress), note: "Converted successfully." };
  if (op === "pdf_to_word") return pdfToWord(file, lang, progress);
  if (op === "ocr") return ocrPdf(file, lang, maxOcrPages, progress);
  throw new AppError("Invalid options.");
}

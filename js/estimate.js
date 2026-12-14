// Optional, background estimate of the compressed size for each level. It never blocks the real compression:
// it runs on a few sample pages for large PDFs, can be cancelled at any time, and fails quietly.
import * as P from "./processing.js";
import { fmtBytes, loadScript } from "./util.js";

export const SAMPLE_PAGES = 3;
export const ESTIMATE_LEVELS = ["low", "medium", "high"];
const tick = () => new Promise((r) => setTimeout(r, 0));

// Pages spread over the whole document, so one cover page does not decide the estimate.
export function pickSamplePages(count, max = SAMPLE_PAGES) {
  if (count <= max) return Array.from({ length: count }, (_, i) => i);
  return Array.from({ length: max }, (_, i) => Math.round((i * (count - 1)) / (max - 1)));
}
export const scaleEstimate = (fileSize, sampleIn, sampleOut) => (sampleIn > 0 ? Math.round((fileSize * sampleOut) / sampleIn) : fileSize);

export function describeEstimate(inSize, outSize, sampled) {
  if (!(inSize > 0) || !(outSize >= 0)) return null;
  if (outSize >= inSize * 0.98) return { saved: 0, label: "no big saving - already well optimised" };
  const saved = Math.max(0, Math.round(100 - (outSize * 100) / inSize));
  return { saved, label: `${sampled ? "about " : ""}${fmtBytes(outSize)} (${saved}% smaller)` };
}

async function makePdfSample(file) {
  await loadScript("pdf-lib.min.js");
  const { PDFDocument } = PDFLib;
  const src = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { updateMetadata: false });
  const n = src.getPageCount();
  if (n <= SAMPLE_PAGES) return null; // small file: just compress all of it
  const out = await PDFDocument.create();
  (await out.copyPages(src, pickSamplePages(n))).forEach((p) => out.addPage(p));
  return new File([await out.save()], "sample.pdf", { type: "application/pdf" });
}

// onLevel(level, { size, sampled, text, saved }) is called as soon as each level is ready. onFail() is called once if it cannot run.
export function startEstimate(file, { onLevel = () => {}, onFail = () => {} } = {}) {
  const token = { cancelled: false };
  const guard = () => { if (token.cancelled) throw new Error("cancelled"); };
  (async () => {
    try {
      const ext = file.name.split(".").pop().toLowerCase();
      let target = file, sampled = false;
      if (ext === "pdf") { const s = await makePdfSample(file); guard(); if (s) { target = s; sampled = true; } }
      for (const level of ESTIMATE_LEVELS) {
        guard(); await tick(); guard();
        const blob = ext === "pdf" ? await P.compressPdf(target, level, guard) : await P.compressOffice(target, level, guard);
        guard();
        const out = Math.min(blob.size, target.size); // the real tool keeps the original when it cannot do better
        const size = sampled ? scaleEstimate(file.size, target.size, out) : out;
        onLevel(level, { size, sampled, ...describeEstimate(file.size, size, sampled) });
      }
    } catch { if (!token.cancelled) onFail(); }
  })();
  return { cancel() { token.cancelled = true; } };
}

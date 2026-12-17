// Compress to an exact size: parse what the user typed and try stronger and stronger settings until the file fits.
import { LEVELS } from "./config.js";

export const MIN_TARGET_BYTES = 10 * 1024;

// Extra, stronger steps used only for "compress to a size". The normal Low / Medium / High levels are unchanged.
export const EXTRA_STEPS = [
  { quality: 0.35, maxDim: 900, dpi: 90 },
  { quality: 0.28, maxDim: 700, dpi: 72 },
  { quality: 0.2, maxDim: 550, dpi: 60 },
  { quality: 0.15, maxDim: 400, dpi: 48 },
];

// "200 KB", "1.5mb", "800k", "2 M" -> bytes. A bare number means KB. Returns null when it cannot be read or is too small.
export function parseTarget(text) {
  const m = String(text ?? "").trim().toLowerCase().replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*(kb|k|mb|m)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]), unit = m[2] || "kb";
  const bytes = Math.round(n * (unit.startsWith("m") ? 1048576 : 1024));
  return bytes >= MIN_TARGET_BYTES ? bytes : null;
}

// The settings to try, from the chosen level up to the strongest.
export function ladder(startLevel = "medium") {
  const order = ["low", "medium", "high"];
  const from = Math.max(0, order.indexOf(startLevel));
  return [...order.slice(from).map((k) => LEVELS[k]), ...EXTRA_STEPS];
}

// A setting between two steps: t = 0 is the weaker one, t = 1 the stronger one.
export const mixSteps = (a, b, t) => ({ quality: a.quality + (b.quality - a.quality) * t, maxDim: Math.round(a.maxDim + (b.maxDim - a.maxDim) * t), dpi: Math.round(a.dpi + (b.dpi - a.dpi) * t) });

// compressFn(params) -> Blob. Stops at the first step that fits, then tries two settings in between the last failing and the first fitting
// step, so the file lands close to the target instead of far below it. Otherwise returns the smallest result reached.
export async function fitToTarget(fileSize, targetBytes, startLevel, compressFn, onStep = () => {}, { refine = true } = {}) {
  if (fileSize <= targetBytes) return { blob: null, fits: true, already: true, steps: 0 };
  const steps = ladder(startLevel);
  let best = null;
  for (let i = 0; i < steps.length; i++) {
    onStep(i + 1, steps.length);
    const blob = await compressFn(steps[i], i);
    if (!best || blob.size < best.size) best = blob;
    if (blob.size <= targetBytes) {
      let fit = blob, calls = i + 1;
      if (refine && i >= 1 && blob.size < targetBytes * 0.9) {
        let lo = 0, hi = 1;
        for (let k = 0; k < 2; k++) {
          const t = (lo + hi) / 2;
          const mid = await compressFn(mixSteps(steps[i - 1], steps[i], t), i); calls++;
          if (mid.size <= targetBytes) { hi = t; if (mid.size > fit.size) fit = mid; } else lo = t;
        }
      }
      return { blob: fit, fits: true, already: false, steps: calls };
    }
  }
  return { blob: best, fits: false, already: false, steps: steps.length };
}

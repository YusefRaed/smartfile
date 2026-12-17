import test from "node:test";
import assert from "node:assert/strict";
import { parseTarget, ladder, fitToTarget, mixSteps, EXTRA_STEPS, MIN_TARGET_BYTES } from "../js/targetSize.js";

test("parseTarget reads KB and MB in several spellings, bare numbers mean KB", () => {
  assert.equal(parseTarget("200 KB"), 200 * 1024);
  assert.equal(parseTarget("1.5mb"), Math.round(1.5 * 1048576));
  assert.equal(parseTarget("800k"), 800 * 1024);
  assert.equal(parseTarget("2 M"), 2 * 1048576);
  assert.equal(parseTarget("300"), 300 * 1024);
  assert.equal(parseTarget("1,5 MB"), Math.round(1.5 * 1048576));
});
test("parseTarget rejects empty, text, negatives and sizes below the minimum", () => {
  for (const bad of ["", "  ", "abc", "-5 MB", "5 GB", "1 KB", null, undefined]) assert.equal(parseTarget(bad), null, String(bad));
  assert.ok(parseTarget("10 KB") >= MIN_TARGET_BYTES);
});
test("ladder starts at the chosen level and always ends with the extra steps", () => {
  assert.equal(ladder("low").length, 3 + EXTRA_STEPS.length);
  assert.equal(ladder("high").length, 1 + EXTRA_STEPS.length);
  assert.equal(ladder("nonsense").length, 3 + EXTRA_STEPS.length);
  const q = ladder("low").map((s) => s.quality);
  assert.deepEqual(q, [...q].sort((a, b) => b - a), "settings only get stronger");
});
test("fitToTarget leaves a file that is already small alone", async () => {
  let calls = 0;
  const r = await fitToTarget(100, 500, "medium", async () => { calls++; return { size: 1 }; });
  assert.equal(r.already, true); assert.equal(calls, 0);
});
test("fitToTarget stops at the first setting that fits", async () => {
  const sizes = [900, 700, 400, 100]; let calls = 0;
  const r = await fitToTarget(1000, 450, "low", async (_p, i) => { calls++; return { size: sizes[i] ?? 50 }; }, () => {}, { refine: false });
  assert.equal(r.fits, true); assert.equal(r.blob.size, 400); assert.equal(calls, 3); assert.equal(r.steps, 3);
});
test("fitToTarget returns the smallest result when the target cannot be reached", async () => {
  const r = await fitToTarget(1000, 10, "high", async (_p, i) => ({ size: 800 - i * 10 }));
  assert.equal(r.fits, false); assert.equal(r.blob.size, 800 - 10 * (1 + EXTRA_STEPS.length - 1));
});
test("fitToTarget reports every step", async () => {
  const seen = [];
  await fitToTarget(1000, 1, "high", async () => ({ size: 500 }), (i, n) => seen.push([i, n]));
  assert.equal(seen.length, 1 + EXTRA_STEPS.length); assert.deepEqual(seen[0], [1, 1 + EXTRA_STEPS.length]);
});
test("fitToTarget refines between steps so the result lands near the target, never above it", async () => {
  // size shrinks smoothly with quality: size = 2000 * quality
  const r = await fitToTarget(5000, 700, "low", async (p) => ({ size: Math.round(2000 * p.quality) }));
  assert.equal(r.fits, true); assert.ok(r.blob.size <= 700, "never above the target"); assert.ok(r.blob.size > 560, `lands close to the target, got ${r.blob.size}`);
});
test("mixSteps interpolates between a weaker and a stronger step", () => {
  const m = mixSteps({ quality: 0.8, maxDim: 2000, dpi: 150 }, { quality: 0.4, maxDim: 1000, dpi: 100 }, 0.5);
  assert.deepEqual(m, { quality: 0.6000000000000001 > 0.6 ? m.quality : 0.6, maxDim: 1500, dpi: 125 });
  assert.ok(Math.abs(m.quality - 0.6) < 1e-9);
});

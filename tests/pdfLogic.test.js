import test from "node:test";
import assert from "node:assert/strict";
import { dropCoveredText, rangesFromCuts, planFromRanges, parseRanges, splitPlan, pickPages, partFileName, cleanStem, formatPageNumber, numberingPlan, viewToPage, placeNumber, cropRect, diffText, pixelDiff, unpredict, samplesToRgba } from "../js/pdfLogic.js";

test("parseRanges reads pages, ranges, open ends and 'all'", () => {
  assert.deepEqual(parseRanges("1-5, 6-10, 11-20", 20).ranges, [{ from: 1, to: 5 }, { from: 6, to: 10 }, { from: 11, to: 20 }]);
  assert.deepEqual(parseRanges("3", 10).ranges, [{ from: 3, to: 3 }]);
  assert.deepEqual(parseRanges("8-", 10).ranges, [{ from: 8, to: 10 }]);
  assert.deepEqual(parseRanges("-3", 10).ranges, [{ from: 1, to: 3 }]);
  assert.deepEqual(parseRanges("all", 4).ranges, [{ from: 1, to: 4 }]);
  assert.equal(parseRanges("1;4\n7-8", 9).ranges.length, 3);
});
test("parseRanges explains mistakes", () => {
  assert.match(parseRanges("", 5).error, /Type the pages/);
  assert.match(parseRanges("abc", 5).error, /not a page/);
  assert.match(parseRanges("-", 5).error, /not a page/);
  assert.match(parseRanges("1-9", 5).error, /Page 9 does not exist/);
  assert.match(parseRanges("0-2", 5).error, /start at 1/);
  assert.match(parseRanges("6", 5).error, /Page 6 does not exist/);
  assert.match(parseRanges("5-2", 9).error, /backwards/);
});
test("splitPlan: the 20-page example gives three files", () => {
  const p = splitPlan("ranges", 20, { text: "1-5, 6-10, 11-20" });
  assert.deepEqual(p.files.map((f) => f.pages.length), [5, 5, 10]);
  assert.equal(p.files[2].label, "pages 11-20");
  assert.equal(p.files[0].pages[0], 0);
});
test("splitPlan: every N pages, each page and extract", () => {
  assert.deepEqual(splitPlan("every", 7, { every: 3 }).files.map((f) => f.pages.length), [3, 3, 1]);
  assert.equal(splitPlan("each", 4).files.length, 4);
  assert.equal(splitPlan("each", 4).files[3].label, "page 4");
  const e = splitPlan("extract", 10, { text: "1-2, 9" });
  assert.equal(e.files.length, 1); assert.deepEqual(e.files[0].pages, [0, 1, 8]);
  assert.match(splitPlan("every", 7, { every: 0 }).error, /1 or more/);
  assert.match(splitPlan("ranges", 7, { text: "x" }).error, /not a page/);
});
test("pickPages: empty means all pages, duplicates are removed", () => {
  assert.deepEqual(pickPages("", 3).pages, [0, 1, 2]);
  assert.deepEqual(pickPages("2-3, 3", 5).pages, [1, 2]);
  assert.match(pickPages("9", 5).error, /does not exist/);
});
test("file names are safe and readable", () => {
  assert.equal(cleanStem("My: Report?.pdf"), "My_ Report_");
  assert.equal(partFileName("report", "pages 1-5"), "report-pages-1-5.pdf");
});
test("page number formats and plan", () => {
  assert.equal(formatPageNumber("n", 3, 10), "3");
  assert.equal(formatPageNumber("page_n", 3, 10), "Page 3");
  assert.equal(formatPageNumber("n_of_total", 3, 10), "3 of 10");
  assert.equal(formatPageNumber("page_n_of_total", 3, 10), "Page 3 of 10");
  assert.equal(numberingPlan(5).length, 5);
  assert.deepEqual(numberingPlan(5, { skipFirst: true }).map((x) => x.number), [2, 3, 4, 5]);
  assert.deepEqual(numberingPlan(5, { start: 10, from: 2, to: 3 }).map((x) => [x.index, x.number]), [[1, 11], [2, 12]]);
});
test("viewToPage maps the displayed page back to the stored page for every rotation", () => {
  assert.deepEqual(viewToPage(10, 20, 600, 800, 0), { x: 10, y: 20, angle: 0 });
  assert.deepEqual(viewToPage(10, 20, 600, 800, 90), { x: 580, y: 10, angle: 90 });
  assert.deepEqual(viewToPage(10, 20, 600, 800, 180), { x: 590, y: 780, angle: 180 });
  assert.deepEqual(viewToPage(10, 20, 600, 800, 270), { x: 20, y: 790, angle: 270 });
});
test("placeNumber puts the number in the chosen corner", () => {
  const bc = placeNumber("bottom-center", 600, 800, 0, 20, 10);
  assert.equal(bc.x, 290); assert.equal(bc.y, 28);
  const tr = placeNumber("top-right", 600, 800, 0, 20, 10);
  assert.equal(tr.x, 552); assert.equal(tr.y, 800 - 28 - 8);
  assert.equal(placeNumber("bottom-left", 600, 800, 0, 20, 10).x, 28);
  assert.equal(placeNumber("bottom-center", 600, 800, 90, 20, 10).angle, 90);
});
test("cropRect converts a box drawn on the display into PDF units, with rotation", () => {
  const page = { x: 0, y: 0, w: 600, h: 800 };
  const r0 = cropRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, page, 0);
  // the box spans 10%..60% from the TOP, so in PDF space (origin bottom-left) it starts at y = 800 - 480 = 320
  assert.deepEqual([r0.x, r0.y, r0.w, r0.h].map(Math.round), [60, 320, 300, 400]);
  const r = cropRect({ x: 0, y: 0, w: 0.5, h: 0.5 }, page, 90);
  assert.equal(Math.round(r.w), 300); assert.equal(Math.round(r.h), 400);
  assert.equal(cropRect({ x: 0.1, y: 0.1, w: 0.001, h: 0.5 }, page, 0), null);
  assert.deepEqual(cropRect({ x: 0, y: 0, w: 1, h: 1 }, { x: 10, y: 20, w: 100, h: 100 }, 0), { x: 10, y: 20, w: 100, h: 100 });
});
test("diffText finds added and removed words", () => {
  const d = diffText("the quick brown fox", "the quick red fox jumps");
  assert.equal(d.removed, 1); assert.equal(d.added, 2); assert.equal(d.same, false);
  assert.ok(d.ops.some((o) => o.type === "del" && o.text === "brown"));
  assert.equal(diffText("same text", "same text").same, true);
  assert.equal(diffText("", "").same, true);
});
test("pixelDiff counts changed pixels and ignores tiny differences", () => {
  const a = new Uint8ClampedArray(16).fill(255), b = new Uint8ClampedArray(16).fill(255);
  b[0] = 0; b[1] = 0; b[2] = 0; b[4] = 250;
  const r = pixelDiff(a, b); assert.equal(r.changed, 1); assert.equal(r.mask[0], 1); assert.equal(r.mask[1], 0);
});
test("unpredict undoes the PNG 'Up' and 'Sub' filters", () => {
  assert.deepEqual([...unpredict(Uint8Array.from([2, 1, 2, 3, 2, 1, 1, 1]), 15, 1, 8, 3)], [1, 2, 3, 2, 3, 4]);
  assert.deepEqual([...unpredict(Uint8Array.from([1, 5, 1, 1]), 11, 1, 8, 3)], [5, 6, 7]);
  const raw = Uint8Array.from([9, 9]); assert.equal(unpredict(raw, 1, 1, 8, 2), raw);
});
test("samplesToRgba handles gray, RGB, indexed, 1-bit and alpha", () => {
  assert.deepEqual([...samplesToRgba({ width: 2, height: 1, bpc: 8, components: 1 }, Uint8Array.from([10, 20]))], [10, 10, 10, 255, 20, 20, 20, 255]);
  assert.deepEqual([...samplesToRgba({ width: 1, height: 1, bpc: 8, components: 3, alpha: Uint8Array.from([7]) }, Uint8Array.from([1, 2, 3]))], [1, 2, 3, 7]);
  assert.deepEqual([...samplesToRgba({ width: 2, height: 1, bpc: 1, components: 1 }, Uint8Array.from([0b10000000]))], [255, 255, 255, 255, 0, 0, 0, 255]);
  assert.deepEqual([...samplesToRgba({ width: 1, height: 1, bpc: 8, components: 1, palette: Uint8Array.from([0, 0, 0, 200, 100, 50]) }, Uint8Array.from([1]))], [200, 100, 50, 255]);
  assert.equal(samplesToRgba({ width: 2, height: 2, bpc: 8, components: 3 }, new Uint8Array(3)), null);
});
test("rangesFromCuts turns clicked cut marks into file ranges", () => {
  assert.deepEqual(rangesFromCuts([], 6), [{ from: 1, to: 6 }]);
  assert.deepEqual(rangesFromCuts([1, 3], 6), [{ from: 1, to: 2 }, { from: 3, to: 4 }, { from: 5, to: 6 }]);
  assert.deepEqual(rangesFromCuts([4, 4, 9, -1], 6), [{ from: 1, to: 5 }, { from: 6, to: 6 }]);
  const p = planFromRanges(rangesFromCuts([2], 5));
  assert.deepEqual(p.map((f) => f.label), ["pages 1-3", "pages 4-5"]); assert.deepEqual(p[1].pages, [3, 4]);
});
test("numberingPlan can number only the clicked pages", () => {
  assert.deepEqual(numberingPlan(5, { only: [1, 3] }).map((x) => [x.index, x.number]), [[1, 2], [3, 4]]);
});
test("cropRect puts the box in the right place on rotated pages", () => {
  const page = { x: 0, y: 0, w: 600, h: 800 }, quarter = { x: 0, y: 0, w: 0.5, h: 0.5 };
  const r = (rot) => { const c = cropRect(quarter, page, rot); return [c.x, c.y, c.w, c.h].map(Math.round); };
  assert.deepEqual(r(0), [0, 400, 300, 400]);
  assert.deepEqual(r(90), [0, 0, 300, 400]);
  assert.deepEqual(r(180), [300, 0, 300, 400]);
  assert.deepEqual(r(270), [300, 400, 300, 400]);
  const off = cropRect({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { x: 20, y: 30, w: 200, h: 100 }, 0);
  assert.deepEqual([off.x, off.y, off.w, off.h], [120, 30, 100, 50]);
});
test("dropCoveredText removes old text hidden under an earlier edit and keeps what you can see", () => {
  const it = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });
  const old = it("JPG to PDF is not in this", 50, 700), shown = it("JPG to PDF is not in thi youssef", 50, 700), other = it("Next line", 50, 680);
  const out = dropCoveredText([old, other, shown], [[48, 695, 300, 14, ["JPG to PDF is not in thi youssef"]]]);
  assert.deepEqual(out.map((x) => x.str), ["Next line", "JPG to PDF is not in thi youssef"]);
  // a deleted line (no new text) removes everything under the patch
  assert.deepEqual(dropCoveredText([old, other], [[48, 695, 300, 14, []]]).map((x) => x.str), ["Next line"]);
  // a second edit on the same line: only the newest text stays
  const second = it("second version", 50, 700);
  const twice = dropCoveredText([old, shown, second], [[48, 695, 300, 14, ["JPG to PDF is not in thi youssef"]], [48, 695, 300, 14, ["second version"]]]);
  assert.deepEqual(twice.map((x) => x.str), ["second version"]);
  // unknown new text: leave the page alone
  assert.equal(dropCoveredText([old, other], [[48, 695, 300, 14, ["something else"]]]).length, 2);
  assert.equal(dropCoveredText([old], []).length, 1);
});

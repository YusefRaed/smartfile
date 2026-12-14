import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTextLines, classifyFont, fitFactor, standardFontName, snapToText, imageBoxes } from '../js/pdfTools.js';
import { OPS, LEVELS, OCR_LANGS } from '../js/config.js';
import { JOB_OPS, COMPRESS_LEVELS, OCR_LANGS as SERVER_OCR } from '../server/validators.js';

const run = (str, x, y, size = 12, width = str.length * 6) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, fontName: 'f1' });

test('groupTextLines joins neighbouring runs on one baseline into a single line', () => {
  const lines = groupTextLines([run('Hello', 10, 100), run('World', 45, 100)]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, 'Hello World');
  assert.equal(lines[0].x, 10);
});
test('groupTextLines keeps distant columns and different baselines separate', () => {
  const lines = groupTextLines([run('Name', 10, 100), run('Price', 300, 100), run('Apple', 10, 80)]);
  assert.deepEqual(lines.map((l) => l.text), ['Name', 'Price', 'Apple']);
});
test('groupTextLines ignores blank, rotated and non-text items', () => {
  const rotated = { str: 'side', transform: [0, 12, -12, 0, 5, 5], width: 20, height: 12 };
  assert.deepEqual(groupTextLines([run('  ', 0, 0), rotated, { type: 'beginMarkedContent' }, null].filter(Boolean)), []);
});
test('groupTextLines orders lines top to bottom and gives each a stable id', () => {
  const lines = groupTextLines([run('bottom', 10, 20), run('top', 10, 200)]);
  assert.deepEqual(lines.map((l) => [l.id, l.text]), [[0, 'top'], [1, 'bottom']]);
});

test('every client operation is accepted by the server with the same input formats', () => {
  for (const [key, op] of Object.entries(OPS)) assert.deepEqual(JOB_OPS[key], op.inputs, key);
});
test('client and server agree on compression levels and OCR languages', () => {
  assert.deepEqual(Object.keys(LEVELS).sort(), [...COMPRESS_LEVELS].sort());
  assert.deepEqual(Object.keys(OCR_LANGS).sort(), [...SERVER_OCR].sort());
});
test('editor operations are hidden from the Operations page', () => {
  assert.equal(OPS.edit_pdf.hidden, true);
  assert.equal(OPS.organize_pdf.hidden, true);
  assert.equal(OPS.compress.hidden, undefined);
});

test('classifyFont reads family, bold and italic from PDF font names', () => {
  assert.deepEqual(classifyFont('ABCDEF+Times-BoldItalic'), { fam: 'serif', b: true, i: true });
  assert.deepEqual(classifyFont('Calibri-Bold'), { fam: 'sans', b: true, i: false });
  assert.deepEqual(classifyFont('CourierNewPS-ItalicMT'), { fam: 'mono', b: false, i: true });
  assert.deepEqual(classifyFont('', 'serif'), { fam: 'serif', b: false, i: false });
  assert.deepEqual(classifyFont('Unknown', ''), { fam: 'sans', b: false, i: false });
});
test('standardFontName picks the matching built-in PDF font', () => {
  assert.equal(standardFontName('sans', false, false), 'Helvetica');
  assert.equal(standardFontName('serif', true, true), 'TimesRomanBoldItalic');
  assert.equal(standardFontName('mono', false, true), 'CourierOblique');
});
test('fitFactor stretches only when the substitute font is close in width', () => {
  assert.equal(fitFactor(100, 100), 1);
  assert.ok(Math.abs(fitFactor(110, 100) - 1.1) < 1e-9);
  assert.equal(fitFactor(300, 100), 1);
  assert.equal(fitFactor(0, 100), 1);
});
test('groupTextLines uses the longest run for the line font and size', () => {
  const big = run('Heading text', 10, 50, 20, 120);
  const tiny = { ...run('1', 133, 50, 8, 5), fontName: 'sup' };
  const [line] = groupTextLines([big, tiny]);
  assert.equal(line.size, 20);
  assert.equal(line.font, 'f1');
});

// ----- highlight snapping and picture detection -----
test('snapToText snaps a rough drag to the covered text line and trims it to the text width', () => {
  const lines = [{ x: 50, y: 700, size: 12, width: 200 }, { x: 50, y: 680, size: 12, width: 120 }];
  const r = snapToText({ x: 40, y: 698, w: 400, h: 10 }, lines);
  assert.equal(r.x, 50);
  assert.equal(r.w, 200);
  assert.ok(r.y < 700 && r.y + r.h > 700);
  assert.ok(r.y + r.h < 715); // does not grab the line below or above
});
test('snapToText leaves the rectangle alone when no text is under it', () => {
  const rect = { x: 10, y: 10, w: 30, h: 12 };
  assert.equal(snapToText(rect, [{ x: 50, y: 700, size: 12, width: 200 }]), rect);
  assert.equal(snapToText(rect, []), rect);
});
const PDFOPS = { save: 1, restore: 2, transform: 3, paintImageXObject: 4, paintFormXObjectBegin: 5, paintFormXObjectEnd: 6 };
const list = (...ops) => ({ fnArray: ops.map((o) => o[0]), argsArray: ops.map((o) => o[1]) });
test('imageBoxes finds a picture from the transform that is active when it is painted', () => {
  const boxes = imageBoxes(list([PDFOPS.save], [PDFOPS.transform, [200, 0, 0, 100, 50, 300]], [PDFOPS.paintImageXObject, ['img1']], [PDFOPS.restore]), PDFOPS);
  assert.deepEqual(boxes, [{ x: 50, y: 300, w: 200, h: 100 }]);
});
test('imageBoxes follows nested transforms, restores state and ignores tiny or repeated images', () => {
  const boxes = imageBoxes(list(
    [PDFOPS.save], [PDFOPS.transform, [2, 0, 0, 2, 10, 10]], [PDFOPS.transform, [30, 0, 0, 20, 5, 5]], [PDFOPS.paintImageXObject, ['a']], [PDFOPS.restore],
    [PDFOPS.save], [PDFOPS.transform, [3, 0, 0, 3, 0, 0]], [PDFOPS.paintImageXObject, ['tiny']], [PDFOPS.restore],
    [PDFOPS.paintFormXObjectBegin, [[1, 0, 0, 1, 100, 100], null]], [PDFOPS.transform, [40, 0, 0, 40, 0, 0]], [PDFOPS.paintImageXObject, ['b']], [PDFOPS.paintImageXObject, ['b']], [PDFOPS.paintFormXObjectEnd],
  ), PDFOPS);
  assert.deepEqual(boxes, [{ x: 20, y: 20, w: 60, h: 40 }, { x: 100, y: 100, w: 40, h: 40 }]);
});

import { makeSignature, signatureInk } from '../js/pdfTools.js';
test('makeSignature shifts the strokes to the origin and keeps a margin', () => {
  const sig = makeSignature([{ pts: [[100, 200], [140, 230]], color: [0, 0, 0], width: 2 }]);
  assert.deepEqual(sig.strokes[0].pts[0], [1.5, 1.5]);
  assert.equal(sig.w0, 43);
  assert.equal(sig.h0, 33);
  assert.equal(makeSignature([]), null);
  assert.equal(makeSignature([{ pts: [], width: 1 }]), null);
});
test('signatureInk scales a signature to the requested width without distorting it', () => {
  const sig = makeSignature([{ pts: [[0, 0], [40, 20]], color: [10, 20, 30], width: 2 }]);
  const [op] = signatureInk(sig, { x: 100, y: 50, w: sig.w0 * 2 });
  assert.equal(op.type, 'ink');
  assert.deepEqual(op.color, [10, 20, 30]);
  assert.equal(op.width, 4);
  assert.deepEqual(op.pts[0], [103, 53]);
  const [half] = signatureInk(sig, { x: 0, y: 0, w: sig.w0 / 2 });
  assert.equal(half.width, 1);
});

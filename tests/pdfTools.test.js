import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTextLines } from '../js/pdfTools.js';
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

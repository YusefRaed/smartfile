import test from 'node:test';
import assert from 'node:assert/strict';
import { uniqueName, summarizeBatch, limitFiles } from '../js/batch.js';
import { pickSamplePages, scaleEstimate, describeEstimate } from '../js/estimate.js';
import { LIMITS } from '../js/config.js';

test('uniqueName keeps the first name and numbers duplicates inside a ZIP', () => {
  const used = new Set();
  assert.equal(uniqueName('report.pdf', used), 'report.pdf');
  assert.equal(uniqueName('report.pdf', used), 'report (2).pdf');
  assert.equal(uniqueName('REPORT.pdf', used), 'REPORT (3).pdf');
  assert.equal(uniqueName('notes', used), 'notes');
  assert.equal(uniqueName('notes', used), 'notes (2)');
});
test('uniqueName removes characters that are not allowed in file names', () => {
  assert.equal(uniqueName('a/b:c?.pdf', new Set()), 'a_b_c_.pdf');
  assert.equal(uniqueName('', new Set()), 'file');
});
test('summarizeBatch counts every status and one failure does not hide the rest', () => {
  const items = [{ status: 'done' }, { status: 'failed' }, { status: 'done' }, { status: 'skipped' }];
  const s = summarizeBatch(items);
  assert.deepEqual([s.done, s.failed, s.skipped], [2, 1, 1]);
  assert.equal(s.text, '2 done, 1 failed, 1 not started');
  assert.equal(summarizeBatch([{ status: 'done' }]).text, '1 done');
});
test('limitFiles keeps at most the plan limit and reports how many were left out', () => {
  assert.deepEqual(limitFiles([], [1, 2, 3], 5), { files: [1, 2, 3], dropped: 0 });
  assert.deepEqual(limitFiles([1, 2, 3], [4, 5, 6], 5), { files: [1, 2, 3, 4, 5], dropped: 1 });
  assert.deepEqual(limitFiles([1, 2], [3], 2), { files: [1, 2], dropped: 1 });
});
test('batch limits exist for both plans and VIP allows more', () => {
  assert.ok(LIMITS.free.batch >= 2);
  assert.ok(LIMITS.vip.batch > LIMITS.free.batch);
});
test('pickSamplePages spreads the sample over the whole document', () => {
  assert.deepEqual(pickSamplePages(2), [0, 1]);
  assert.deepEqual(pickSamplePages(3), [0, 1, 2]);
  assert.deepEqual(pickSamplePages(11), [0, 5, 10]);
  assert.deepEqual(pickSamplePages(100), [0, 50, 99]);
});
test('scaleEstimate scales the sample ratio up to the whole file', () => {
  assert.equal(scaleEstimate(10_000_000, 1_000_000, 400_000), 4_000_000);
  assert.equal(scaleEstimate(500, 0, 10), 500);
});
test('describeEstimate says "about" only for sampled estimates and handles no saving', () => {
  const a = describeEstimate(4_000_000, 1_000_000, true);
  assert.equal(a.saved, 75);
  assert.match(a.label, /^about /);
  assert.match(a.label, /75% smaller/);
  assert.doesNotMatch(describeEstimate(4_000_000, 1_000_000, false).label, /about/);
  assert.equal(describeEstimate(1000, 1000, false).saved, 0);
  assert.equal(describeEstimate(0, 10, false), null);
});

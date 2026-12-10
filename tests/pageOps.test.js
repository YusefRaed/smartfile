import test from 'node:test';
import assert from 'node:assert/strict';
import { createPages, movePage, duplicatePage, rotatePage, removePage, isChanged, luminance } from '../js/pageOps.js';

const srcs = (list) => list.map((p) => p.src);

test('createPages builds one entry per page with unique keys', () => {
  const pages = createPages(4);
  assert.deepEqual(srcs(pages), [0, 1, 2, 3]);
  assert.equal(new Set(pages.map((p) => p.key)).size, 4);
  assert.equal(createPages(0).length, 0);
});
test('movePage reorders pages and does not mutate the input', () => {
  const pages = createPages(4);
  const moved = movePage(pages, 0, 2);
  assert.deepEqual(srcs(moved), [1, 2, 0, 3]);
  assert.deepEqual(srcs(pages), [0, 1, 2, 3]);
});
test('movePage clamps the target and ignores invalid indexes', () => {
  const pages = createPages(3);
  assert.deepEqual(srcs(movePage(pages, 0, 99)), [1, 2, 0]);
  assert.deepEqual(srcs(movePage(pages, 2, -4)), [2, 0, 1]);
  assert.equal(movePage(pages, 7, 0), pages);
  assert.equal(movePage(pages, 1, 1), pages);
});
test('duplicatePage inserts a copy right after the original with a new key', () => {
  const pages = createPages(3);
  const next = duplicatePage(pages, 1);
  assert.deepEqual(srcs(next), [0, 1, 1, 2]);
  assert.notEqual(next[1].key, next[2].key);
});
test('rotatePage wraps around in 90 degree steps', () => {
  let pages = createPages(2);
  pages = rotatePage(pages, 0, 90);
  assert.equal(pages[0].rotation, 90);
  pages = rotatePage(pages, 0, 270);
  assert.equal(pages[0].rotation, 0);
  pages = rotatePage(pages, 0, -90);
  assert.equal(pages[0].rotation, 270);
  assert.equal(pages[1].rotation, 0);
});
test('removePage deletes a page but never the last one', () => {
  const pages = createPages(2);
  assert.deepEqual(srcs(removePage(pages, 0)), [1]);
  assert.equal(removePage(createPages(1), 0).length, 1);
});
test('isChanged detects reorder, rotation, duplicate and delete', () => {
  const pages = createPages(3);
  assert.equal(isChanged(pages, 3), false);
  assert.equal(isChanged(movePage(pages, 0, 1), 3), true);
  assert.equal(isChanged(rotatePage(pages, 2, 90), 3), true);
  assert.equal(isChanged(duplicatePage(pages, 0), 3), true);
  assert.equal(isChanged(removePage(pages, 1), 3), true);
});
test('luminance separates light and dark backgrounds', () => {
  assert.ok(luminance([255, 255, 255]) > 200);
  assert.ok(luminance([10, 10, 10]) < 30);
});

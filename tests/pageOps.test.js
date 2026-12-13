import test from 'node:test';
import assert from 'node:assert/strict';
import { createPages, movePage, duplicatePage, rotatePage, removePage, isChanged, luminance, createLanePages, totalPages, flatPages, movePageAcross, rotateLanePage, duplicateLanePage, removeLanePage, removeLane, lanesChanged, rebuildLanes } from '../js/pageOps.js';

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

// ----- multi-PDF lanes -----
const two = () => [{ id: 1, name: 'a', pages: createLanePages(3, 10) }, { id: 2, name: 'b', pages: createLanePages(2, 20) }];
const shape = (lanes) => lanes.map((l) => l.pages.map((p) => `${p.doc}:${p.src}`));

test('createLanePages tags pages with their source document', () => {
  const lanes = two();
  assert.deepEqual(shape(lanes), [['10:0', '10:1', '10:2'], ['20:0', '20:1']]);
  assert.equal(totalPages(lanes), 5);
  assert.equal(flatPages(lanes).length, 5);
});
test('movePageAcross moves a page into another lane before the target index', () => {
  const lanes = two();
  const next = movePageAcross(lanes, { lane: 0, index: 1 }, { lane: 1, index: 0 });
  assert.deepEqual(shape(next), [['10:0', '10:2'], ['10:1', '20:0', '20:1']]);
  assert.deepEqual(shape(lanes), [['10:0', '10:1', '10:2'], ['20:0', '20:1']]); // input untouched
});
test('movePageAcross can append to the end of a lane and reorders inside one lane', () => {
  const lanes = two();
  assert.deepEqual(shape(movePageAcross(lanes, { lane: 0, index: 0 }, { lane: 1, index: 2 })), [['10:1', '10:2'], ['20:0', '20:1', '10:0']]);
  assert.deepEqual(shape(movePageAcross(lanes, { lane: 0, index: 0 }, { lane: 0, index: 2 })), [['10:1', '10:2', '10:0'], ['20:0', '20:1']]);
  assert.equal(movePageAcross(lanes, { lane: 5, index: 0 }, { lane: 0, index: 0 }), lanes);
  assert.equal(movePageAcross(lanes, { lane: 0, index: 9 }, { lane: 1, index: 0 }), lanes);
});
test('lane page edits keep other lanes and refuse to delete the last page', () => {
  const lanes = two();
  assert.equal(rotateLanePage(lanes, 1, 0, 90)[1].pages[0].rotation, 90);
  assert.equal(rotateLanePage(lanes, 1, 0, 90)[0], lanes[0]);
  assert.equal(duplicateLanePage(lanes, 0, 1)[0].pages.length, 4);
  assert.equal(removeLanePage(lanes, 0, 0)[0].pages.length, 2);
  const single = [{ id: 1, name: 'a', pages: createLanePages(1, 1) }, { id: 2, name: 'b', pages: [] }];
  assert.equal(removeLanePage(single, 0, 0), single);
});
test('removeLane drops a whole PDF but never the last remaining pages', () => {
  const lanes = two();
  assert.deepEqual(shape(removeLane(lanes, 0)), [['20:0', '20:1']]);
  const onlyOne = [{ id: 1, name: 'a', pages: createLanePages(2, 1) }, { id: 2, name: 'b', pages: [] }];
  assert.equal(removeLane(onlyOne, 0), onlyOne);
});
test('lanesChanged detects merges, reorders, rotations and deletions', () => {
  const one = [{ id: 1, name: 'a', pages: createLanePages(3, 1) }];
  assert.equal(lanesChanged(one, 1, 3), false);
  assert.equal(lanesChanged(one, 2, 3), true);
  assert.equal(lanesChanged(rotateLanePage(one, 0, 0, 90), 1, 3), true);
  assert.equal(lanesChanged(removeLanePage(one, 0, 2), 1, 3), true);
  assert.equal(lanesChanged(movePageAcross(one, { lane: 0, index: 0 }, { lane: 0, index: 2 }), 1, 3), true);
});
test('rebuildLanes turns lane sizes into consecutive page ranges of the merged file', () => {
  const lanes = rebuildLanes([{ id: 1, name: 'a', count: 2 }, { id: 2, name: 'b', count: 3 }], 99);
  assert.deepEqual(shape(lanes), [['99:0', '99:1'], ['99:2', '99:3', '99:4']]);
  assert.deepEqual(lanes.map((l) => l.name), ['a', 'b']);
});

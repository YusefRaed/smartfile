import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, GROUPS, groupOf, searchTools, suggestTools, withFile } from '../js/tools.js';

const ids = (list) => list.map((t) => t.id);

test('the home grid has 20 tools, which fills five rows of four', () => {
  assert.equal(TOOLS.length, 20);
  assert.equal(new Set(ids(TOOLS)).size, 20);
});
test('every tool opens an existing page and a valid tool in it', () => {
  for (const t of TOOLS) assert.match(t.href, /^(operations|editor|tool)\.html\?(op|tab|tool)=|^(compress|ocr)\.html$/, t.id);
});
test('searchTools finds tools by what people type, including partial words', () => {
  assert.ok(ids(searchTools('merge')).includes('merge'));
  assert.ok(ids(searchTools('shrink')).includes('compress'));
  assert.ok(ids(searchTools('shr')).includes('compress'));
  assert.equal(searchTools('scan')[0].id, 'ocr'); // title matches rank first
  assert.ok(ids(searchTools('scan')).includes('jpg_to_pdf'));
  assert.deepEqual(ids(searchTools('sign pen')), ['sign']);
  assert.equal(searchTools('   ').length, TOOLS.length);
  assert.equal(searchTools('split')[0].id, 'split');
  assert.ok(ids(searchTools('page numbers')).includes('numbers'));
  assert.ok(ids(searchTools('png')).includes('pdf_to_png'));
  assert.deepEqual(searchTools('zzzz'), []);
});
test('suggestTools lists what can be done with a file, by extension', () => {
  assert.deepEqual(ids(suggestTools('Report.DOCX')), ['compress', 'word_to_pdf']);
  assert.deepEqual(ids(suggestTools('photo.jpeg')), ['jpg_to_pdf']);
  assert.deepEqual(ids(suggestTools('logo.PNG')), ['jpg_to_pdf']);
  assert.ok(['split', 'crop', 'numbers', 'compare', 'extract_images'].every((x) => ids(suggestTools('a.pdf')).includes(x)));
  assert.ok(ids(suggestTools('scan.pdf')).includes('ocr') && ids(suggestTools('scan.pdf')).includes('merge'));
  assert.deepEqual(suggestTools('notes.txt'), []);
  assert.deepEqual(suggestTools('noextension'), []);
});
test('withFile marks a link so the next page picks up the handed-over file', () => {
  assert.equal(withFile('operations.html?op=ocr'), 'operations.html?op=ocr&file=1');
  assert.equal(withFile('editor.html'), 'editor.html?file=1');
});
test('every tool sits in exactly one group, so nothing is hard to find', () => {
  const grouped = GROUPS.flatMap((g) => g.ids);
  assert.equal(grouped.length, new Set(grouped).size);
  assert.deepEqual([...grouped].sort(), ids(TOOLS).sort());
  for (const t of TOOLS) assert.ok(groupOf(t.id), t.id);
});

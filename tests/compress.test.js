import test from "node:test";
import assert from "node:assert/strict";
import { ascii85Decode, asciiHexDecode } from "../js/processing.js";
import { LEVELS } from "../js/config.js";

const text = (bytes) => new TextDecoder().decode(bytes);

test("ASCII85 decoding (used by some scanners and PDF libraries)", () => {
  const dec = (s) => text(ascii85Decode(new TextEncoder().encode(s)));
  assert.equal(dec('87cURD]i,"Ebo80~>'), "Hello World!");
  assert.equal(dec('87cURD]i,"Ebo7~>'), "Hello World"); // last group shorter than 5 characters
  assert.equal(dec('87cURD]i,\n"Ebo7~>'), "Hello World"); // line breaks are ignored
  assert.deepEqual([...ascii85Decode(new TextEncoder().encode("z~>"))], [0, 0, 0, 0]); // z = four zero bytes
});

test("ASCII hex decoding", () => {
  assert.equal(text(asciiHexDecode(new TextEncoder().encode("48656C6C6F>"))), "Hello");
  assert.equal(text(asciiHexDecode(new TextEncoder().encode("48 65 6c\n6c 6F>"))), "Hello");
  assert.deepEqual([...asciiHexDecode(new TextEncoder().encode("4>"))], [0x40]); // odd length: last digit padded with 0
});

test("every compression level has a quality, a pixel limit and a target dpi", () => {
  for (const level of ["low", "medium", "high"]) {
    const { quality, maxDim, dpi } = LEVELS[level];
    assert.ok(quality > 0 && quality < 1);
    assert.ok(maxDim > 0 && dpi > 0);
  }
});

test("stronger levels always mean fewer pixels and lower quality", () => {
  assert.ok(LEVELS.low.dpi > LEVELS.medium.dpi && LEVELS.medium.dpi > LEVELS.high.dpi);
  assert.ok(LEVELS.low.quality > LEVELS.medium.quality && LEVELS.medium.quality > LEVELS.high.quality);
  assert.ok(LEVELS.low.maxDim > LEVELS.medium.maxDim && LEVELS.medium.maxDim > LEVELS.high.maxDim);
});

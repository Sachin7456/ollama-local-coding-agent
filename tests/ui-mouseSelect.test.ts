// Auto-tests: mouseSelect (pure selection core) + viewportModel (screen-row reconstruction).

import { test } from "node:test";
import assert from "node:assert/strict";
import { isDoubleClick, orderSpan, sliceCols, extractSelection, renderSelectedRow } from "../src/ui/mouseSelect.ts";
import { hardWrap, buildViewportRows } from "../src/ui/viewportModel.ts";

test("isDoubleClick: close in time AND space", () => {
  assert.equal(isDoubleClick({ at: 0, x: 5, y: 3 }, { at: 400, x: 5, y: 3 }), true);
  assert.equal(isDoubleClick({ at: 0, x: 5, y: 3 }, { at: 400, x: 6, y: 3 }), true); // 1 cell of jitter allowed
  assert.equal(isDoubleClick({ at: 0, x: 5, y: 3 }, { at: 600, x: 5, y: 3 }), false); // too slow
  assert.equal(isDoubleClick({ at: 0, x: 5, y: 3 }, { at: 100, x: 9, y: 3 }), false); // too far
  assert.equal(isDoubleClick(null, { at: 100, x: 1, y: 1 }), false);
});

test("orderSpan normalizes endpoints into reading order", () => {
  assert.deepEqual(orderSpan({ x: 9, y: 2 }, { x: 1, y: 1 }), { from: { x: 1, y: 1 }, to: { x: 9, y: 2 } });
  assert.deepEqual(orderSpan({ x: 7, y: 4 }, { x: 2, y: 4 }), { from: { x: 2, y: 4 }, to: { x: 7, y: 4 } });
});

test("sliceCols slices by display columns; wide chars count 2 and stay whole", () => {
  assert.equal(sliceCols("hello", 1, 3), "ell");
  assert.equal(sliceCols("日本語", 0, 1), "日"); // cols 0-1 = first wide char
  assert.equal(sliceCols("日本語", 2, 3), "本");
  assert.equal(sliceCols("a日b", 1, 2), "日"); // overlap keeps the whole wide char
  assert.equal(sliceCols("abc", 5, 9), ""); // past the end
});

test("extractSelection: soft-wrapped rows join bare, hard breaks keep \\n", () => {
  const rows = [
    { text: "first line", joinsNext: false },
    { text: "a very long l", joinsNext: true }, // soft-wrapped pair
    { text: "ogical line", joinsNext: false },
    { text: "tail", joinsNext: false },
  ];
  assert.equal(extractSelection(rows, { x: 6, y: 0 }, { x: 1, y: 3 }), "line\na very long logical line\nta");
  // single row span, reversed drag direction
  assert.equal(extractSelection(rows, { x: 4, y: 0 }, { x: 0, y: 0 }), "first");
});

test("renderSelectedRow paints an inverse span (empty span still shows one cell)", () => {
  assert.equal(renderSelectedRow("hello", 1, 3), "h\x1b[7mell\x1b[27mo");
  assert.equal(renderSelectedRow("", 0, 0), "\x1b[7m \x1b[27m");
  assert.equal(renderSelectedRow("hi", 0, 99), "\x1b[7mhi\x1b[27m"); // to end of row
});

test("a wide char straddling a span edge lands in exactly ONE bucket (no duplication, no width drift)", () => {
  // 你=cols 0-1, 好=cols 2-3; span [3,6] catches 好 mid-glyph → it must appear ONCE, inside the highlight
  assert.equal(renderSelectedRow("你好 world", 3, 6), "你\x1b[7m好 wo\x1b[27mrld");
});

test("zero-width codepoints (combining marks) travel with their base char — no column drift", () => {
  const cafe = "café latte"; // e + COMBINING acute (decomposed) → 'cafe&#x301;' occupies cols 0-3
  assert.equal(sliceCols(cafe, 0, 3), "café"); // the mark comes along with its base char
  assert.equal(sliceCols(cafe, 5, 9), "latte"); // columns after it are NOT shifted by the zero-width mark
  assert.deepEqual(hardWrap("caféx", 5), ["caféx"]); // 5 cells, not 6 — wrap agrees with the terminal
});
test("hardWrap: cell-exact (not word wrap), wide chars never split", () => {
  assert.deepEqual(hardWrap("abcdef", 3), ["abc", "def"]);
  assert.deepEqual(hardWrap("ab cd", 4), ["ab c", "d"]); // no word-boundary preference — terminals don't have one
  assert.deepEqual(hardWrap("ab日cd", 3), ["ab", "日c", "d"]); // 日 (2 cells) won't fit after "ab"
  assert.deepEqual(hardWrap("", 5), [""]);
});

test("buildViewportRows: models the post-snap layout (top-start, scroll on overflow), frameTop, ANSI stripped", () => {
  const short = buildViewportRows("one\ntwo\n", "\x1b[36m❯\x1b[0m abc", 10, 4);
  assert.deepEqual(short.rows.map((r) => r.text), ["one", "two", "❯ abc", ""]); // starts at the TOP, padded below
  assert.equal(short.frameTop, 2); // the composer frame's first row sits under the two tail rows
  const wrapped = buildViewportRows("", "0123456789ABC", 10, 2);
  assert.deepEqual(wrapped.rows.map((r) => r.text), ["0123456789", "ABC"]);
  assert.equal(wrapped.rows[0].joinsNext, true); // soft wrap → selection re-joins without \n
  assert.equal(wrapped.frameTop, 0);
  const overflow = buildViewportRows("l1\nl2\nl3\n", "frame", 10, 2); // more content than the screen holds
  assert.deepEqual(overflow.rows.map((r) => r.text), ["l3", "frame"]); // the terminal scrolled — last rows win
  assert.equal(overflow.frameTop, 1);
});

// Auto-tests: pure caret (row,col) math for placing the real terminal cursor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { caretRowCol, indexFromRowCol } from "../src/ui/caret.ts";

test("single line: prompt width offsets the column", () => {
  assert.deepEqual(caretRowCol("hello", 5, 2, 80), { row: 0, col: 7 }); // "> hello", caret after o
  assert.deepEqual(caretRowCol("hello", 2, 2, 80), { row: 0, col: 4 }); // caret after "he"
  assert.deepEqual(caretRowCol("", 0, 2, 80), { row: 0, col: 2 }); // empty → just after the prompt
});

test("multi-line: continuation gutter + logical line", () => {
  assert.deepEqual(caretRowCol("ab\ncd", 4, 2, 80, 2), { row: 1, col: 3 }); // 2nd line "  c", caret after c
  assert.deepEqual(caretRowCol("ab\ncd", 2, 2, 80, 2), { row: 0, col: 4 }); // end of line 1
});

test("wrapping at cols; cursor index is clamped", () => {
  assert.deepEqual(caretRowCol("aaaaa", 5, 0, 3), { row: 1, col: 2 }); // 5 chars wrap at 3 → row 1 col 2
  assert.deepEqual(caretRowCol("hi", 99, 2, 80), { row: 0, col: 4 }); // out-of-range cursor clamps to end
});

test("indexFromRowCol: inverse of caretRowCol (round-trips a click)", () => {
  const text = "hello world";
  for (const idx of [0, 3, 5, 8, 11]) {
    const { row, col } = caretRowCol(text, idx, 2, 80);
    assert.equal(indexFromRowCol(text, row, col, 2, 80), idx, `round-trip idx ${idx}`);
  }
});

test("indexFromRowCol: multi-line click lands on the right logical line", () => {
  const text = "ab\ncd";
  const { row, col } = caretRowCol(text, 4, 2, 80, 2); // after 'c' on line 2
  assert.equal(indexFromRowCol(text, row, col, 2, 80, 2), 4);
});

test("indexFromRowCol: a click past the end clamps to the nearest index", () => {
  const text = "hi";
  assert.equal(indexFromRowCol(text, 0, 999, 2, 80), 2); // far right → end
});

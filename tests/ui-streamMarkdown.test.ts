// Auto-tests: the streaming block splitter that feeds the live markdown renderer. Pure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { takeCompleteBlocks } from "../src/ui/streamMarkdown.ts";

test("takeCompleteBlocks: a trailing block with no terminating blank stays in `rest`", () => {
  assert.deepEqual(takeCompleteBlocks("a\n\nb"), { blocks: ["a"], rest: "b" });
});

test("takeCompleteBlocks: a trailing blank closes the final block", () => {
  assert.deepEqual(takeCompleteBlocks("a\n\nb\n\n"), { blocks: ["a", "b"], rest: "" });
});

test("takeCompleteBlocks: a blank line INSIDE a ``` fence does not split it", () => {
  const r = takeCompleteBlocks("```js\nx\n\ny\n```\n\n");
  assert.deepEqual(r, { blocks: ["```js\nx\n\ny\n```"], rest: "" });
});

test("takeCompleteBlocks: an unclosed fence keeps everything from the fence line in `rest`", () => {
  assert.deepEqual(takeCompleteBlocks("a\n\n```js\nx"), { blocks: ["a"], rest: "```js\nx" });
});

test("takeCompleteBlocks: a table with no trailing blank is held whole in `rest` (never split mid-row)", () => {
  const tbl = "| A | B |\n|---|---|\n| 1 | 2 |";
  assert.deepEqual(takeCompleteBlocks(tbl), { blocks: [], rest: tbl });
});

test("takeCompleteBlocks: a LOOSE table (blank lines between rows) emits as ONE clean block when a non-table line follows", () => {
  // the real-world bug: LLMs sprinkle blank lines between rows — a naive blank-split made an empty box + orphan raw rows
  const loose = "| A | B |\n|---|---|\n| 1 | 2 |\n\n| 3 | 4 |\n\nDone.";
  assert.deepEqual(takeCompleteBlocks(loose), { blocks: ["| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |"], rest: "Done." });
});

test("takeCompleteBlocks: a blank right after the separator is dropped (no empty box + orphan rows)", () => {
  assert.deepEqual(takeCompleteBlocks("| A | B |\n|---|---|\n\n| 1 | 2 |\n\ndone"),
    { blocks: ["| A | B |\n|---|---|\n| 1 | 2 |"], rest: "done" });
});

test("takeCompleteBlocks: a table + trailing blank (nothing after yet) is HELD — it may be a loose table still streaming", () => {
  const tbl = "| A | B |\n|---|---|\n| 1 | 2 |";
  const first = takeCompleteBlocks(tbl + "\n\n"); // held whole, not emitted
  assert.deepEqual(first, { blocks: [], rest: tbl + "\n\n" });
  // the next chunk brings another row + a real terminator → the table emits with BOTH rows, blank dropped
  const second = takeCompleteBlocks(first.rest + "| 3 | 4 |\n\nAfter");
  assert.deepEqual(second, { blocks: ["| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |"], rest: "After" });
});

test("takeCompleteBlocks: consecutive blank lines collapse; empty input is empty", () => {
  assert.deepEqual(takeCompleteBlocks("a\n\n\n\nb\n\n"), { blocks: ["a", "b"], rest: "" });
  assert.deepEqual(takeCompleteBlocks(""), { blocks: [], rest: "" });
  assert.deepEqual(takeCompleteBlocks("\n\n"), { blocks: [], rest: "" });
});

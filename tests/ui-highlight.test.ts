// Auto-tests: language-aware syntax highlighting (pure). Every colored slice is verbatim → stripped == input.

import { test } from "node:test";
import assert from "node:assert/strict";
import { highlightCode, highlightLine, langSpec } from "../src/ui/highlight.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi } from "../src/ui/width.ts";

test("highlightCode: no-op passthrough when theme disabled", () => {
  assert.equal(highlightCode("const x = 1", "ts", makeTheme(false)), "const x = 1");
});

test("highlightCode: no-op for unknown language even when themed", () => {
  assert.equal(highlightCode("some prose here", "brainfuck", makeTheme(true)), "some prose here");
});

test("highlightLine: colors tokens but preserves exact text (themed)", () => {
  const spec = langSpec("ts");
  assert.ok(spec);
  const out = highlightLine('const n = 42 // note', spec!, makeTheme(true));
  assert.ok(out.includes("\x1b["), "should contain ANSI");
  assert.equal(stripAnsi(out), 'const n = 42 // note', "stripped output equals input");
});

test("highlightLine: strings and comments handled", () => {
  const spec = langSpec("py");
  assert.ok(spec);
  const out = highlightLine('x = "hi" # done', spec!, makeTheme(true));
  assert.equal(stripAnsi(out), 'x = "hi" # done');
});

test("langSpec: known aliases resolve, unknown → null", () => {
  assert.ok(langSpec("JavaScript"));
  assert.ok(langSpec("  bash "));
  assert.equal(langSpec("cobol"), null);
});

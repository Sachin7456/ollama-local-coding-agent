// Auto-tests: drag-and-drop path normalization (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDroppedPaths, looksLikePath, splitDropTokens } from "../src/ui/dnd.ts";

test("looksLikePath: recognizes abs/home/rel/Windows/UNC, rejects prose", () => {
  assert.ok(looksLikePath("/home/u/a.txt"));
  assert.ok(looksLikePath("~/notes.md"));
  assert.ok(looksLikePath("./src/x.ts"));
  assert.ok(looksLikePath("C:\\Users\\x\\a.txt"));
  assert.ok(looksLikePath("\\\\server\\share\\f"));
  assert.equal(looksLikePath("hello world"), false);
});

test("normalizeDroppedPaths: unquotes and un-escapes spaces", () => {
  assert.deepEqual(normalizeDroppedPaths("/home/u/a.txt"), ["/home/u/a.txt"]);
  assert.deepEqual(normalizeDroppedPaths("'/home/u/my file.txt'"), ["/home/u/my file.txt"]);
  assert.deepEqual(normalizeDroppedPaths("/home/u/my\\ file.txt"), ["/home/u/my file.txt"]);
});

test("normalizeDroppedPaths: multiple files; preserves Windows backslashes", () => {
  assert.deepEqual(normalizeDroppedPaths('/a/b.txt "/c/d e.txt"'), ["/a/b.txt", "/c/d e.txt"]);
  assert.deepEqual(normalizeDroppedPaths("C:\\Users\\x\\a.txt"), ["C:\\Users\\x\\a.txt"]);
  assert.deepEqual(normalizeDroppedPaths("just some words"), []);
});

test("splitDropTokens: quote-aware tokenizer", () => {
  assert.deepEqual(splitDropTokens('a "b c" d'), ["a", "b c", "d"]);
});

test("normalizeDroppedPaths: lowercase drive letter is uppercased", () => {
  assert.deepEqual(normalizeDroppedPaths("c:\\Users\\x\\.env.example"), ["C:\\Users\\x\\.env.example"]);
});

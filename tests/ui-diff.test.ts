// Auto-tests: unified-diff detection + colorization. Pure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeDiff, renderDiff, diffStats, formatDiffStat, computeLineDiff, formatFileDiff, renderFileDiff } from "../src/ui/diff.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi } from "../src/ui/width.ts";

test("looksLikeDiff: real diff structure only (hunk header / git banner / ---+++ pair)", () => {
  assert.equal(looksLikeDiff("@@ -1,2 +1,3 @@\n context"), true);
  assert.equal(looksLikeDiff("diff --git a/x b/x\n+add"), true);
  assert.equal(looksLikeDiff("--- a/x\n+++ b/x\n+add\n-rm"), true);
  // bare +/- lines are NOT a diff — otherwise markdown/code floods the transcript as a full "diff"
  assert.equal(looksLikeDiff("+added\n-removed"), false);
  assert.equal(looksLikeDiff("- one\n- two\n- three\n- four"), false); // markdown bullet list
  assert.equal(looksLikeDiff("just a normal message"), false);
});

test("diffStats: counts +/- content lines, ignores +++/--- headers", () => {
  const diff = "--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n context\n-old line\n+new line\n+another add";
  assert.deepEqual(diffStats(diff), { added: 2, removed: 1 });
  assert.deepEqual(diffStats("no diff here"), { added: 0, removed: 0 });
});

test("computeLineDiff: LCS struct with counts, line numbers, context; new file = all adds", () => {
  const d = computeLineDiff("a\nb\nc", "a\nB\nc"); // change the middle line
  assert.equal(d.added, 1);
  assert.equal(d.removed, 1);
  assert.ok(d.lines.some((l) => l.tag === "-" && l.text === "b" && l.oldNo === 2)); // removed keeps old line no
  assert.ok(d.lines.some((l) => l.tag === "+" && l.text === "B" && l.newNo === 2)); // added keeps new line no
  assert.ok(d.lines.some((l) => l.tag === " " && l.text === "a")); // context line kept
  const same = computeLineDiff("x\ny", "x\ny");
  assert.deepEqual([same.added, same.removed], [0, 0]);
  const created = computeLineDiff("", "one\ntwo");
  assert.deepEqual([created.added, created.removed], [2, 0]);
});

test("formatFileDiff: ● <ourTool>(path) header + numbered lines; renderFileDiff only colors", () => {
  const d = computeLineDiff("a\nb\nc", "a\nB\nc");
  const plain = formatFileDiff("f.txt", "edit_file", d);
  assert.match(plain, /^● edit_file\(f\.txt\)  \+1 -1/); // OUR tool name, not "Update"
  assert.match(plain, /\d+ - b/); // numbered removed line
  assert.match(plain, /\d+ \+ B/); // numbered added line
  const colored = renderFileDiff(plain, makeTheme(true));
  assert.ok(colored.includes("\x1b[")); // colorized
  assert.equal(stripAnsi(colored), plain); // styling only — text unchanged
});

test("formatDiffStat: +N -N (green/red), ±0 when empty", () => {
  assert.equal(stripAnsi(formatDiffStat(2, 1, makeTheme(true))), "+2 -1");
  assert.equal(formatDiffStat(3, 0, makeTheme(false)), "+3");
  assert.equal(formatDiffStat(0, 0, makeTheme(false)), "±0");
});

test("renderDiff: colors add/del/hunk; plain preserves the text", () => {
  const diff = "@@ -1 +1 @@\n-old\n+new";
  const plain = renderDiff(diff, makeTheme(false));
  assert.equal(plain, diff); // theme off → identical text
  const themed = renderDiff(diff, makeTheme(true));
  assert.ok(themed.includes("\x1b["));
  assert.equal(stripAnsi(themed), diff); // styling only, content unchanged
});

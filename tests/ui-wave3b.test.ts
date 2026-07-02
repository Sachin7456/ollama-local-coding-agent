// Auto-tests: Wave 3B pure cores — fzf-style fuzzy scoring, OSC-52 clipboard, terminal title, spinner stall
// surfacing, word-level diff bounds. (Controller keys — Esc-Esc/stash/Ctrl+L — are tested in ui-inputController.)

import { test } from "node:test";
import assert from "node:assert/strict";
import { fuzzyScore, fuzzyRank } from "../src/ui/fuzzy.ts";
import { osc52Copy, OSC52_RAW_CAP } from "../src/ui/clipboard.ts";
import { setTitleSeq, sanitizeTitle } from "../src/ui/title.ts";
import { formatSpinner, STALL_WARN_SECS } from "../src/ui/spinner.ts";
import { commonEnds, computeLineDiff, formatFileDiff, renderFileDiff } from "../src/ui/diff.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi } from "../src/ui/width.ts";
import { filtered, makeList } from "../src/ui/selectList.ts";

test("fuzzyScore: subsequence required; boundaries/camel/acronyms outrank mid-word scatter", () => {
  assert.equal(fuzzyScore("xyz", "hello"), null);
  assert.equal(fuzzyScore("", "anything"), 0);
  const wordStart = fuzzyScore("mod", "model")!;
  const midScatter = fuzzyScore("mod", "amordx")!; // same chars buried mid-word with a gap
  assert.ok(wordStart > midScatter, "word-start consecutive beats mid-word scatter");
  const acronym = fuzzyScore("mod", "my old dog")!; // word-initials — fzf-style HIGH rank by design
  assert.ok(acronym > midScatter, "acronym (word initials) also outranks mid-word scatter");
  const camel = fuzzyScore("fb", "fooBar")!;
  const plain = fuzzyScore("fb", "afxbx")!;
  assert.ok(camel > plain, "camelCase hump bonus");
});

test("fuzzyRank: filters non-matches, ranks better first, stable on ties", () => {
  const items = ["help", "model", "mode"];
  assert.deepEqual(fuzzyRank("m", items, (s) => s), ["model", "mode"]); // tie → original order
  assert.deepEqual(fuzzyRank("", items, (s) => s), items);
  const ranked = fuzzyRank("mdl", ["xmxdxlx", "model"], (s) => s);
  assert.equal(ranked[0], "model"); // boundary-anchored beats buried scatter
});

test("selectList.filtered now fuzzy: subsequence matches rank in", () => {
  const s = { ...makeList([{ label: "help", value: 1 }, { label: "history", value: 2 }]), filter: "hp" };
  assert.deepEqual(filtered(s).map((i) => i.label), ["help"]); // h..p subsequence; history has no p
});

test("osc52Copy: base64 payload, cap + truncation flag, tmux wrap", () => {
  const c = osc52Copy("hello", {});
  assert.equal(c.seq, `\x1b]52;c;${Buffer.from("hello").toString("base64")}\x07`);
  assert.equal(c.truncated, false);
  const big = osc52Copy("x".repeat(OSC52_RAW_CAP + 10), {});
  assert.equal(big.copied, OSC52_RAW_CAP);
  assert.equal(big.truncated, true);
  assert.ok(osc52Copy("t", { TMUX: "/tmp/t,1,0" }).seq.startsWith("\x1bPtmux;"));
});

test("title: OSC 0 framing + sanitize/cap", () => {
  assert.equal(setTitleSeq("qwen"), "\x1b]0;qwen\x07");
  assert.equal(sanitizeTitle("a\x1bb\x07c"), "a b c");
  assert.equal(sanitizeTitle("x".repeat(300)).length, 128);
});

test("spinner stall: quiet stream surfaces a warning at the threshold", () => {
  const line = { verb: "working", elapsedMs: 20_000, idleSecs: STALL_WARN_SECS + 2 };
  const out = formatSpinner(0, line, makeTheme(false));
  assert.ok(out.includes(`no output ${STALL_WARN_SECS + 2}s`));
  const fresh = formatSpinner(0, { ...line, idleSecs: 2 }, makeTheme(false));
  assert.ok(!fresh.includes("no output"));
});

test("commonEnds: prefix/suffix without overlap", () => {
  assert.deepEqual(commonEnds("const a = 1", "const a = 2"), { pre: 10, suf: 0 });
  assert.deepEqual(commonEnds("abc", "abc"), { pre: 3, suf: 0 });
  assert.deepEqual(commonEnds("xay", "xby"), { pre: 1, suf: 1 });
});

test("renderFileDiff: word-level inverse highlight on a paired -/+ line (themed); plain output unchanged", () => {
  const d = computeLineDiff("const n = 1\n", "const n = 2\n");
  const text = formatFileDiff("a.ts", "edit_file", d);
  const plain = renderFileDiff(text, makeTheme(false));
  assert.equal(stripAnsi(plain), plain, "plain theme adds no codes");
  const themed = renderFileDiff(text, makeTheme(true));
  assert.ok(themed.includes("\x1b[7m"), "inverse SGR marks the changed word");
  assert.equal(stripAnsi(themed), text, "styling never mutates the diff text");
});

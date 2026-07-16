// Auto-tests: pragmatic Markdown → ANSI (subset). Pure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { renderInline, renderMarkdown } from "../src/ui/markdown.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi } from "../src/ui/width.ts";

test("renderInline: strips markers when plain, styles when themed", () => {
  assert.equal(renderInline("**bold** and `code` and *it*", makeTheme(false)), "bold and code and it");
  const themed = renderInline("**b**", makeTheme(true));
  assert.ok(themed.includes("\x1b[") && stripAnsi(themed) === "b");
});

test("renderMarkdown: headings, lists, blockquotes, fenced code (plain)", () => {
  const md = "# Title\n\n- one\n- two\n\n> note\n\n```\ncode line\n```";
  const out = renderMarkdown(md, makeTheme(false));
  assert.ok(out.includes("Title") && !out.includes("# Title")); // heading marker gone
  assert.ok(out.includes("• one") && out.includes("• two")); // bullets
  assert.ok(out.includes("│ note")); // blockquote
  assert.ok(out.includes("code line") && !out.includes("```")); // fence kept content, dropped markers
});

test("renderMarkdown: wraps long paragraphs to cols", () => {
  const out = renderMarkdown("aa bb cc dd ee ff", makeTheme(false), 6);
  assert.ok(out.includes("\n"));
});

test("renderMarkdown: #/##/### get a dim underline rule sized to the heading; #### does not", () => {
  const h2 = renderMarkdown("## Fastest Trains", makeTheme(false), 80).split("\n");
  assert.equal(h2[0], "Fastest Trains"); // marker stripped
  assert.equal(h2[1], "─".repeat("Fastest Trains".length)); // rule matches the heading width
  const h3 = renderMarkdown("### Tips", makeTheme(false), 80).split("\n");
  assert.equal(h3[1], "─".repeat("Tips".length)); // ### still ruled
  const h4 = renderMarkdown("#### Deep", makeTheme(false), 80);
  assert.ok(h4.includes("Deep") && !h4.includes("─")); // #### is plain (no rule → no clutter)
});

test("renderMarkdown: the heading rule is clamped to cols (never spills)", () => {
  const out = renderMarkdown("# A Very Long Heading That Exceeds The Width", makeTheme(false), 10).split("\n");
  assert.ok(out[1].length <= 10 && /^─+$/.test(out[1])); // rule width ≤ cols
});

test("renderMarkdown: bullets are tiered by indent depth (• / ◦ / –)", () => {
  const md = "- top\n  - mid\n    - deep";
  const out = renderMarkdown(md, makeTheme(false), 80);
  assert.ok(out.includes("• top"));
  assert.ok(out.includes("  ◦ mid"));
  assert.ok(out.includes("    – deep"));
});

test("renderMarkdown: a TAB-indented bullet tiers like a 2-space indent (not top-level)", () => {
  const out = renderMarkdown("- top\n\t- child", makeTheme(false), 80);
  assert.ok(out.includes("• top") && out.includes("◦ child")); // tab → depth 1 → ◦, not •
});

test("renderMarkdown: tolerates CRLF — headings/bullets render, no stray \\r, not raw markdown", () => {
  const out = renderMarkdown("## Title\r\n\r\n- one\r\n", makeTheme(false), 80);
  assert.ok(!out.includes("\r"), "no carriage return survives");
  assert.ok(out.includes("Title") && !out.includes("## Title"), "heading rendered, marker gone");
  assert.ok(out.includes("─".repeat("Title".length)), "heading rule still emitted under CRLF");
  assert.ok(out.includes("• one"), "bullet rendered under CRLF");
});

test("renderMarkdown: ordered-list items keep their number", () => {
  const out = renderMarkdown("1. first\n2. second", makeTheme(false), 80);
  assert.ok(out.includes("1. first") && out.includes("2. second"));
});

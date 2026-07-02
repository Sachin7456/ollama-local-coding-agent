// Auto-tests: OSC-8 hyperlinks (pure) + that width.ts strips OSC so visible width stays correct.

import { test } from "node:test";
import assert from "node:assert/strict";
import { hyperlink, linkifyMarkdown } from "../src/ui/osc8.ts";
import { stripAnsi, stringWidth } from "../src/ui/width.ts";

test("hyperlink: wraps text in an OSC-8 anchor; disabled → plain", () => {
  const link = hyperlink("docs", "https://example.com");
  assert.ok(link.includes("\x1b]8;;https://example.com"), "has OSC-8 open with url");
  assert.equal(stripAnsi(link), "docs", "visible text is just the label");
  assert.equal(hyperlink("docs", "https://example.com", false), "docs");
  assert.equal(hyperlink("docs", ""), "docs"); // no url → plain
});

test("stripAnsi/stringWidth account for OSC-8 (invisible)", () => {
  assert.equal(stringWidth(hyperlink("hi", "https://a.b/very/long/path")), 2);
});

test("linkifyMarkdown: converts [text](url); no-op when disabled", () => {
  const s = "see [the docs](https://x.y/z) now";
  const on = linkifyMarkdown(s, true);
  assert.ok(on.includes("\x1b]8;;https://x.y/z"));
  assert.equal(stripAnsi(on), "see the docs now");
  assert.equal(linkifyMarkdown(s, false), s);
});

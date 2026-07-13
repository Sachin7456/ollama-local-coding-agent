// Auto-tests: the zero-dep HTML→text stripper. Must PRESERVE links (the tier-3 origin set).

import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToText, decodeEntities } from "../src/web/htmlText.ts";

test("htmlToText: drops boilerplate (script/style/nav/footer), keeps body text", () => {
  const html = `<nav>MENU</nav><main><p>Hello <b>world</b>.</p><script>evil()</script><footer>©2026</footer></main>`;
  const { text } = htmlToText(html, "https://x.com/");
  assert.ok(text.includes("Hello world."));
  assert.ok(!text.includes("MENU") && !text.includes("evil"));
});

test("htmlToText: PRESERVES anchors as `text (absURL)` and resolves relative hrefs against the base", () => {
  const html = `<p>See <a href="/docs/x">the docs</a> and <a href="https://ext.com/y">ext</a>.</p>`;
  const { text, links } = htmlToText(html, "https://site.com/page");
  assert.ok(text.includes("the docs (https://site.com/docs/x)"), text);
  assert.ok(text.includes("ext (https://ext.com/y)"));
  assert.deepEqual(links, ["https://site.com/docs/x", "https://ext.com/y"]); // the tier-3 origin set
});

test("htmlToText: a <base href> overrides the page base for relative resolution", () => {
  const html = `<head><base href="https://cdn.com/app/"></head><a href="z">Z</a>`;
  const { links } = htmlToText(html, "https://site.com/page");
  assert.deepEqual(links, ["https://cdn.com/app/z"]);
});

test("htmlToText: non-http(s) anchors keep only their text (no link); links are capped + deduped", () => {
  const html = `<a href="mailto:x@y.com">mail</a> <a href="/a">A</a> <a href="/a">A2</a> <a href="/b">B</a>`;
  const { text, links } = htmlToText(html, "https://x.com/", { maxLinks: 1 });
  assert.ok(text.includes("mail") && !text.includes("mailto")); // non-http → text only
  assert.equal(links.length, 1, "capped at maxLinks"); // /a deduped, cap 1
});

test("htmlToText: prefers <article>/<main> content + truncates with a marker", () => {
  const html = `<div>SIDEBAR junk</div><article><p>${"word ".repeat(50)}</p></article>`;
  const { text } = htmlToText(html, "https://x.com/", { maxChars: 40 });
  assert.ok(!text.includes("SIDEBAR"));
  assert.ok(/truncated at 40 chars/.test(text));
});

test("decodeEntities: named + numeric + hex refs", () => {
  assert.equal(decodeEntities("a &amp; b &lt;c&gt; &#39;q&#39; &#x41;"), "a & b <c> 'q' A");
});

test("decodeEntities: SINGLE-pass — does not double-decode (&amp;lt; stays literal &lt;)", () => {
  assert.equal(decodeEntities("a &amp;lt; b"), "a &lt; b");
  assert.equal(decodeEntities("&amp;#38;"), "&#38;");
});

test("decodeEntities: refuses control/surrogate code points (entity-smuggled ESC/NUL dropped)", () => {
  assert.equal(decodeEntities("he&#27;&#91;2Jllo&#0;x"), "he[2Jllox"); // ESC(27) + NUL(0) dropped, '[' (91) kept
  assert.equal(decodeEntities("a&#xD800;b"), "ab"); //                    lone surrogate dropped
});

test("htmlToText: links are DEDUPED, not merely capped", () => {
  const html = `<a href="/a">A</a> <a href="/a">A2</a> <a href="/b">B</a>`;
  const { links } = htmlToText(html, "https://x.com/", { maxLinks: 10 });
  assert.deepEqual(links, ["https://x.com/a", "https://x.com/b"]);
});

test("htmlToText: data-href (and other *-href attrs) is NOT harvested as a link", () => {
  const { links } = htmlToText(`<a data-href="http://evil.com/x">t</a>`, "https://x.com/");
  assert.equal(links.length, 0, "only a real whitespace-delimited href counts");
});

test("htmlToText: an entity-encoded control char never reaches the output text (terminal-injection guard)", () => {
  const { text } = htmlToText("<p>he&#27;&#91;2Jllo&#0;x</p>", "https://x.com/");
  assert.ok(!/\u001b|\u0000/.test(text), "no ESC/NUL in output");
  assert.ok(text.includes("he[2Jllox"));
});

test("htmlToText: hostile unclosed drop-blocks are handled in LINEAR time (no ReDoS) and never leak", () => {
  const hostile = "keep-me " + "<script >".repeat(40000); // 40k unclosed openers → O(n²) for a `[\\s\\S]*?</tag>` regex
  const t0 = Date.now();
  const { text } = htmlToText(hostile, "https://x.com/");
  const ms = Date.now() - t0;
  assert.ok(!text.includes("<script"), "raw script never leaks");
  assert.ok(text.includes("keep-me"));
  assert.ok(ms < 3000, `linear scan must stay fast on hostile input; took ${ms}ms`);
});

test("htmlToText: an early empty <article> does not blank the page (main-content bias needs substance)", () => {
  const html = `<article></article><p>REAL ${"content ".repeat(30)}</p>`;
  const { text } = htmlToText(html, "https://x.com/");
  assert.ok(text.includes("REAL"), "a tiny first <article> must not be chosen over the real body");
});

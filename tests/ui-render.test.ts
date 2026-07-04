// Auto-tests: the unified event renderer (pure → returns the string to print). Zero deps.

import { test } from "node:test";
import assert from "node:assert/strict";
import { renderEvent, renderEventJson, previewArgs, toolCallLabel, compactToolLine, renderPlanBox, renderCompactionBox, parseChangeHeaders, renderTurnChanges, type RenderCtx } from "../src/ui/render.ts";
import { stripAnsi as strip, stringWidth } from "../src/ui/width.ts";
import { makeTheme } from "../src/ui/theme.ts";

const CTX: RenderCtx = { theme: makeTheme(false), cols: 80, markdown: true };

test("renderEventJson: one JSON object per event (--output-format json)", () => {
  const s = renderEventJson({ type: "done", reason: "model returned a final answer", turns: 2 });
  const o = JSON.parse(s);
  assert.equal(o.type, "done");
  assert.equal(o.turns, 2);
  assert.equal(JSON.parse(renderEventJson({ type: "tool_result", tool: "grep", decision: "allow", content: "x", turn: 1 })).tool, "grep");
});

test("assistant: markdown text (non-stream); tool calls; nothing while streaming", () => {
  assert.ok(renderEvent({ type: "assistant", text: "**hi** there", toolCalls: [], turn: 1 }, CTX).includes("hi there"));
  const calls = renderEvent(
    { type: "assistant", text: "", toolCalls: [{ id: "1", function: { name: "read_file", arguments: { path: "a" } } }], turn: 1 },
    CTX,
  );
  assert.ok(calls.includes("→ read_file"));
  assert.equal(renderEvent({ type: "assistant", text: "streamed", toolCalls: [], turn: 1 }, { ...CTX, streaming: true }), "");
});

test("tool-call preview: a long write_file body collapses to a head + (+N lines); short args stay verbatim", () => {
  const body = Array.from({ length: 120 }, (_, i) => `<div>row ${i}</div>`).join("\n");
  const out = renderEvent(
    { type: "assistant", text: "", toolCalls: [{ id: "1", function: { name: "write_file", arguments: { path: "sun/index.html", content: body } } }], turn: 1 },
    CTX,
  );
  assert.ok(out.includes("→ write_file"));
  assert.ok(out.includes('"path":"sun/index.html"'), "the path stays fully visible");
  assert.ok(out.includes("(+120 lines)"), "the body collapses to a line count");
  assert.ok(!out.includes("<div>row 50</div>"), "the file body is NOT dumped into the transcript");
  assert.ok(out.split("\n").every((l) => l.length < 400), "the call line stays short");
  // previewArgs directly: long single-line strings collapse by char count
  assert.ok(previewArgs({ q: "x".repeat(200) }).includes("(+200 chars)"));
  assert.equal(previewArgs({ path: "a.txt" }), '{"path":"a.txt"}');
});

test("parseChangeHeaders + renderTurnChanges: pull +N/-M per file, render a totalled summary", () => {
  const content = "● write_file(app/index.html)  +14 -0\n1 + <html>\n● edit_file(app/style.css)  +3 -1\n2 + body{}";
  const changes = parseChangeHeaders(content);
  assert.deepEqual(changes, [
    { path: "app/index.html", added: 14, removed: 0 },
    { path: "app/style.css", added: 3, removed: 1 },
  ]);
  const out = strip(renderTurnChanges(changes, makeTheme(false)));
  assert.match(out, /changed 2 files/);
  assert.match(out, /app\/index\.html/);
  assert.match(out, /app\/style\.css/);
  assert.equal(renderTurnChanges([], makeTheme(false)), ""); // nothing changed → empty
});

test("toolCallLabel: picks the key argument (path/pattern/command/query), truncates long values", () => {
  assert.equal(toolCallLabel({ path: "merged-app/script.js" }), "merged-app/script.js");
  assert.equal(toolCallLabel({ pattern: "**/*.ts", path: "src" }), "**/*.ts");
  assert.equal(toolCallLabel({ command: "npm test" }), "npm test");
  assert.equal(toolCallLabel({ query: "invoice" }), "invoice");
  assert.equal(toolCallLabel({}), "");
  assert.ok(toolCallLabel({ command: "x".repeat(80) }).endsWith("…"));
});

test("compactToolLine: ✓ for a completed read, ✗ + reason for a denial/error (ANSI-stripped assertions)", () => {
  const t = makeTheme(false);
  assert.equal(strip(compactToolLine("read_file", "allow", "app/script.js", "", t)), "  ✓ read_file  app/script.js");
  assert.equal(
    strip(compactToolLine("multi_edit", "deny", "app/style.css", "Permission denied: plan mode is read-only.", t)),
    "  ✗ multi_edit app/style.css  plan mode is read-only.",
  );
  assert.match(strip(compactToolLine("bash", "allow", "ls", "Error: boom", t)), /^  ✗ bash ls  boom/);
});

test("present_plan result renders as a rounded box (steps readable, notes dimmable)", () => {
  const content = "PLAN — Merge apps\n1. Create files\n   copy both apps\n2. Wire weather";
  const out = renderEvent({ type: "tool_result", tool: "present_plan", decision: "allow", content, turn: 1 }, CTX);
  assert.ok(out.includes("╭") && out.includes("╰"), "boxed");
  assert.ok(out.includes("1. Create files") && out.includes("2. Wire weather"));
  assert.ok(out.includes("copy both apps"));
  // errors fall through to the normal one-line result path (no box)
  const err = renderEvent({ type: "tool_result", tool: "present_plan", decision: "allow", content: "Error: 'steps' must be a non-empty array of { step, note? }.", turn: 1 }, CTX);
  assert.ok(!err.includes("╭"));
});

test("plan box auto-sizes + WRAPS long notes so nothing overflows the border", () => {
  const longNote = "HTML structure — display, buttons (AC, C, %, division, times, minus, plus, 0-9, dot, equals), keyboard hint";
  const content = `PLAN — Calculator\n1. Create index.html\n   ${longNote}\n2. Wire logic`;
  const out = renderPlanBox(content, 80, makeTheme(false));
  const lines = strip(out).split("\n");
  // every boxed row is exactly the box width — the long note wrapped instead of spilling past │
  const widths = new Set(lines.map((l) => stringWidth(l)));
  assert.equal(widths.size, 1, `all rows share the box width; got ${[...widths].join(",")}`);
  assert.ok([...widths][0] <= 78, "never exceeds the max box width");
  assert.ok(lines.every((l) => l.startsWith("╭") || l.startsWith("╰") || l.startsWith("│")), "each row is a proper box row");
  assert.ok(lines.filter((l) => l.startsWith("│")).length > 4, "the long note added wrapped rows");
  // dynamic: a short plan yields a narrower box than the max
  const narrow = strip(renderPlanBox("PLAN — Tiny\n1. Do it", 80, makeTheme(false))).split("\n");
  assert.ok(stringWidth(narrow[0]) < 78, "auto-sized narrower than max for short content");
});

test("renderCompactionBox: boxed summary with stats + the files touched (paths truncated, capped at 8)", () => {
  const files = Array.from({ length: 10 }, (_, i) => ({ path: `app/file${i}.ts`, action: i % 2 ? "edited" : "read" }));
  const out = strip(renderCompactionBox({ summarized: 12, trimmedChars: 45000, pct: 0.38 }, files, 80, makeTheme(false)));
  assert.ok(out.includes("╭") && out.includes("╰"), "boxed");
  assert.match(out, /Context compacted/);
  assert.match(out, /12 messages summarized/);
  assert.match(out, /~45k chars/);
  assert.match(out, /~38% full/);
  assert.match(out, /app\/file0\.ts/);
  assert.match(out, /\(edited\)/);
  assert.match(out, /…and 2 more/); // capped at 8 of 10
  // no files + no trim → still a valid box
  assert.ok(strip(renderCompactionBox({ summarized: 3 }, [], 80, makeTheme(false))).includes("Context compacted"));
});

test("tool_result: one-line summary, or a colorized diff", () => {
  const r = renderEvent({ type: "tool_result", tool: "read_file", decision: "allow", content: "ok done", turn: 1 }, CTX);
  assert.ok(r.includes("↳ [allow] read_file:"));
  const d = renderEvent({ type: "tool_result", tool: "edit", decision: "allow", content: "@@ -1 +1 @@\n-a\n+b", turn: 1 }, CTX);
  assert.ok(d.includes("+b") && d.includes("-a"));
});

test("tool_result: a long markdown file read collapses to ONE line, not a full 'diff' (no transcript flood)", () => {
  // a doc full of bullet lists + "+" lines used to trip looksLikeDiff and dump the whole file into the transcript
  const md = ["# Title", "- one", "- two", "- three", "+ plus a", "+ plus b", ...Array.from({ length: 200 }, (_, i) => `- item ${i}`)].join("\n");
  const out = renderEvent({ type: "tool_result", tool: "powershell", decision: "allow", content: md, turn: 1 }, CTX);
  assert.ok(out.includes("↳ [allow] powershell:"), "renders the compact one-line tool summary");
  assert.equal(strip(out).split("\n").filter((l) => l.trim()).length, 1, "collapses to a single line");
});

test("warning + compaction + context meter", () => {
  assert.ok(renderEvent({ type: "warning", code: "x", message: "watch out", turn: 1 }, CTX).includes("⚠️"));
  assert.ok(renderEvent({ type: "compaction", summarized: 3, turn: 1 }, CTX).includes("compacted context"));
  assert.ok(renderEvent({ type: "context", usedTokens: 80, numCtx: 100, turn: 1 }, CTX).includes("context")); // warn → shown
  assert.equal(renderEvent({ type: "context", usedTokens: 10, numCtx: 100, turn: 1 }, CTX), ""); // quiet when low
});

test("scope prefixes worker lines; done renders nothing", () => {
  const s = renderEvent({ type: "tool_result", tool: "grep", decision: "allow", content: "hit", turn: 1 }, { ...CTX, scope: "w1" });
  assert.ok(s.startsWith("[w1] "));
  assert.equal(renderEvent({ type: "done", reason: "x", turns: 1 }, CTX), "");
});

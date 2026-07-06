// Tier-1 terminal testing: feed our UI's real ANSI output through the headless VT-grid emulator and assert what the
// user would actually SEE — box integrity, no right-edge overflow, the output-flood fix, cursor position — at real
// terminal geometry and multiple widths. Automates the raw-mode checks that used to need human eyes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { VTerminal, renderToGrid } from "./vtTerminal.ts";
import { stringWidth } from "../src/ui/width.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { renderEvent, renderPlanBox, renderCompactionBox, renderEffectBox } from "../src/ui/render.ts";
import { explainDestructiveCommand } from "../src/permissions/destructiveEffects.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";
import { isErDiagram, parseErDiagram, renderErDiagram } from "../src/ui/erDiagram.ts";
import { renderDiff } from "../src/ui/diff.ts";
import { renderSubagentPanel, renderDashboard } from "../src/ui/dashboard.ts";
import { renderTodos } from "../src/ui/todo.ts";

const T = makeTheme(false);
const ctx = (cols: number) => ({ theme: T, cols, markdown: false, threshold: 0.75 });

function assertNoOverflow(vt: VTerminal, cols: number, label: string): void {
  for (const l of vt.visibleLines()) {
    assert.ok(stringWidth(l) <= cols, `${label}: line overflows ${cols} cols (w=${stringWidth(l)}): ${JSON.stringify(l)}`);
  }
}

// ── the emulator itself must be trustworthy (a buggy VT = false test results) ──────────────────────────────────

test("VT: plain text + newlines land on successive rows; cursor tracks", () => {
  const vt = renderToGrid("hello\nworld", { cols: 20, rows: 5 });
  assert.deepEqual(vt.screenRows().slice(0, 2), ["hello", "world"]);
  assert.deepEqual(vt.cursor(), { row: 1, col: 5 });
});

test("VT: autowrap at the right edge", () => {
  const vt = renderToGrid("abcdefghij", { cols: 4, rows: 5 });
  assert.deepEqual(vt.screenRows().slice(0, 3), ["abcd", "efgh", "ij"]);
});

test("VT: CUP positions the cursor; text overwrites at that cell", () => {
  const vt = renderToGrid("\x1b[2;3Hxy", { cols: 10, rows: 5 });
  assert.equal(vt.screenRows()[1], "  xy");
  assert.deepEqual(vt.cursor(), { row: 1, col: 4 });
});

test("VT: ED2 clears the screen, ED3 clears scrollback, EL0 clears to EOL", () => {
  const vt = new VTerminal({ cols: 10, rows: 3 });
  vt.feed("line1\nline2\nline3\nline4"); // line1 scrolls off the top
  assert.ok(vt.scrollbackRows().includes("line1"));
  vt.feed("\x1b[3J");
  assert.deepEqual(vt.scrollbackRows(), []);
  vt.feed("\x1b[2J");
  assert.ok(vt.screenRows().every((r) => r === ""));
});

test("VT: SGR colors and OSC sequences are consumed — same geometry as plain", () => {
  const plain = renderToGrid("Hello World", { cols: 20 });
  const decorated = renderToGrid("\x1b[31mHello\x1b[0m \x1b]8;;http://x\x07World\x1b]8;;\x07", { cols: 20 });
  assert.equal(decorated.screenRows()[0], "Hello World");
  assert.deepEqual(decorated.screenRows(), plain.screenRows());
});

test("VT: wide chars occupy two cells (width-aware wrap)", () => {
  const vt = renderToGrid("漢字", { cols: 3, rows: 3 }); // 漢 fills cols 0-1; 字 wraps to the next row
  assert.equal(vt.screenRows()[0], "漢");
  assert.equal(vt.screenRows()[1], "字");
});

test("VT: content beyond the screen rows is preserved in scrollback", () => {
  const vt = new VTerminal({ cols: 10, rows: 2 });
  vt.feed("a\nb\nc\nd");
  assert.deepEqual(vt.allRows().filter((r) => r), ["a", "b", "c", "d"]);
});

test("VT: carriage return overwrites in place", () => {
  const vt = renderToGrid("XXXXX\rab", { cols: 10, rows: 2 });
  assert.equal(vt.screenRows()[0], "abXXX");
});

// ── the actual point: verify pending UI features at real geometry, no human eyes needed ────────────────────────

test("UI/flood: a long markdown tool_result collapses to ONE visible line, no overflow (today's fix)", () => {
  const md = ["# Title", "- one", "- two", "- three", "+ a", "+ b", ...Array.from({ length: 300 }, (_, i) => `- item ${i}`)].join("\n");
  const cols = 80;
  const out = renderEvent({ type: "tool_result", tool: "powershell", decision: "allow", content: md, turn: 1 }, ctx(cols));
  const vt = renderToGrid(out, { cols, rows: 60 });
  assert.equal(vt.visibleLines().length, 1, "a 300-line file must not flood the transcript");
  assertNoOverflow(vt, cols, "flood");
});

test("UI/plan box: rectangular and never spills past the right border, across widths", () => {
  const content = [
    "Refactor the auth module",
    "- Extract token validation into its own function with a very long descriptive note that must wrap inside the box and never spill past the right border",
    "- Add unit tests",
    "- Update the docs",
  ].join("\n");
  for (const cols of [80, 60, 40, 30]) {
    const vt = renderToGrid(renderPlanBox(content, cols, T), { cols, rows: 60 });
    assertNoOverflow(vt, cols, `plan@${cols}`);
    const box = vt.visibleLines();
    const w = stringWidth(box[0]);
    for (const l of box) assert.equal(stringWidth(l), w, `plan@${cols}: box not rectangular: ${JSON.stringify(l)}`);
  }
});

test("UI/table: a markdown table with a long cell never overflows, across widths", () => {
  const md = [
    "| Name | Role | Notes |",
    "|------|------|-------|",
    "| Alice | Admin | manages everything |",
    "| Bob | User | limited access to some resources that makes this particular cell rather long indeed |",
  ].join("\n");
  for (const cols of [80, 50, 40]) {
    const vt = renderToGrid(renderMarkdown(md, T, cols), { cols, rows: 60 });
    assertNoOverflow(vt, cols, `table@${cols}`);
  }
});

test("UI/ER diagram: entity boxes + relationships never overflow, across widths", () => {
  const er = [
    "erDiagram",
    "  USER ||--o{ ORDER : places",
    "  USER {",
    "    int id",
    "    string name",
    "    string email",
    "  }",
    "  ORDER {",
    "    int id",
    "    date created",
    "  }",
  ].join("\n");
  assert.ok(isErDiagram(er), "sanity: sample parses as an erDiagram");
  for (const cols of [80, 50, 40]) {
    const vt = renderToGrid(renderErDiagram(parseErDiagram(er), cols, T), { cols, rows: 60 });
    assertNoOverflow(vt, cols, `er@${cols}`);
  }
});

test("UI: colors never change geometry — plan box is identical with and without a color theme", () => {
  const content = "Refactor auth\n- extract token validation into a helper with a fairly long note that wraps\n- add tests";
  const cols = 70;
  const plain = renderToGrid(renderPlanBox(content, cols, makeTheme(false)), { cols, rows: 40 });
  const color = renderToGrid(renderPlanBox(content, cols, makeTheme(true)), { cols, rows: 40 });
  assert.deepEqual(color.screenRows(), plain.screenRows());
});

// ── the rest of the committed-UI surface (boxes/panels the transcript keeps) ───────────────────────────────────

test("UI/compaction box: rectangular + no overflow across widths", () => {
  const files = [
    { path: "src/very/long/path/to/some/deeply/nested/module/file.ts", action: "edited" },
    { path: "README.md", action: "read" },
  ];
  for (const cols of [80, 60, 40]) {
    const vt = renderToGrid(renderCompactionBox({ summarized: 5, trimmedChars: 3200, pct: 0.62 }, files, cols, T), { cols, rows: 40 });
    assertNoOverflow(vt, cols, `compaction@${cols}`);
    const box = vt.visibleLines();
    const w = stringWidth(box[0]);
    for (const l of box) assert.equal(stringWidth(l), w, `compaction@${cols}: not rectangular: ${JSON.stringify(l)}`);
  }
});

test("UI/subagent panel: rows never overflow (task truncated to fit) across widths", () => {
  const agents = [
    { label: "worker#1", task: "refactor the authentication module and add tests for every edge case imaginable", tokens: 12800, done: false },
    { label: "worker#2", task: "update the docs", tokens: 3400, done: true },
  ];
  for (const cols of [80, 50]) {
    const vt = renderToGrid(renderSubagentPanel(agents, cols, T).join("\n"), { cols, rows: 40 });
    assertNoOverflow(vt, cols, `subagents@${cols}`);
    assert.ok(vt.visibleLines().join("\n").includes("worker#1"));
  }
});

test("UI/diff render: added and removed lines both appear in the grid", () => {
  const diff = "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n keep this\n-old line\n+new line";
  const vt = renderToGrid(renderDiff(diff, T), { cols: 80, rows: 40 });
  const text = vt.visibleLines().join("\n");
  assert.ok(text.includes("new line") && text.includes("old line"), "both +/- lines rendered");
});

test("UI/todos: glyphs + text render; in-progress shows its activeForm", () => {
  const todos = [
    { content: "Run tests", status: "in_progress", activeForm: "Running tests" },
    { content: "Write docs", status: "pending" },
    { content: "Fix the bug", status: "completed" },
  ];
  const vt = renderToGrid(renderTodos(todos, T), { cols: 60, rows: 20 });
  const text = vt.visibleLines().join("\n");
  assert.ok(text.includes("Running tests"), "in-progress item shows activeForm");
  assert.ok(text.includes("Write docs") && text.includes("Fix the bug"));
});

test("UI/effect box (destructive-command 2FA): headline + fields render, no overflow across widths", () => {
  const effect = explainDestructiveCommand("rm -rf ./build ./dist");
  assert.ok(effect, "sample command is destructive");
  for (const cols of [80, 60, 40]) {
    const vt = renderToGrid(renderEffectBox(effect, cols, T), { cols, rows: 40 });
    assertNoOverflow(vt, cols, `effect@${cols}`);
    const text = vt.visibleLines().join("\n");
    assert.ok(text.includes("PERMANENTLY DELETES"), "shows the red headline");
    assert.ok(text.includes("cannot be undone"), "shows the undo note");
    assert.ok(text.includes("./build"), "names the target");
  }
});

test("UI/dashboard: per-agent rows render", () => {
  const agents = [
    { label: "orchestrator", tokens: 16900, done: true },
    { label: "worker#1", tokens: 8200, done: true },
  ];
  const vt = renderToGrid(renderDashboard(agents, T), { cols: 70, rows: 20 });
  const text = vt.visibleLines().join("\n");
  assert.ok(text.includes("orchestrator") && text.includes("worker#1"));
});

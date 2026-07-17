// Auto-tests: pure todo checklist model + renderer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { renderTodos, todoSummary, latestTodoList, windowTodoLines, type Todo } from "../src/ui/todo.ts";

test("latestTodoList: unwraps the <tool_output> wrapper + returns the latest, skipping an errored list", () => {
  const wrap = (s: string): string => `<tool_output>\n${s}\n</tool_output>`; // how history actually stores a tool result
  const msgs = [
    { role: "user", content: "build" },
    { role: "tool", tool_name: "todo_write", content: wrap("Task list (0/2):\n☐ step 1\n☐ step 2") },
    { role: "assistant", content: "working" },
    { role: "tool", tool_name: "todo_write", content: wrap("Task list (1/2):\n✓ step 1\n▶ step 2") }, // the LATEST
    { role: "tool", tool_name: "read_file", content: wrap("…") },
  ];
  const got = latestTodoList(msgs as never);
  assert.equal(got, "Task list (1/2):\n✓ step 1\n▶ step 2"); // unwrapped — no tags fed to the renderer
  assert.ok(got && !got.includes("<tool_output>"), "the wrapper must be stripped");
  assert.equal(latestTodoList([{ role: "user", content: "hi" }] as never), null); // none → null
  // an errored todo_write (wrapped) is skipped after unwrapping — don't re-pin an error as the checklist
  assert.equal(latestTodoList([{ role: "tool", tool_name: "todo_write", content: wrap("Error: bad args") }] as never), null);
});
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi } from "../src/ui/width.ts";

const todos: Todo[] = [
  { content: "Read config", status: "completed" },
  { content: "Run tests", activeForm: "Running tests", status: "in_progress" },
  { content: "Write docs", status: "pending" },
];

test("todoSummary: completed/total", () => {
  assert.equal(todoSummary(todos), "1/3");
  assert.equal(todoSummary([]), "0/0");
});

test("windowTodoLines: a long checklist is capped around the ▶ item with hidden-count rows (footer must fit the viewport)", () => {
  const t = makeTheme(false);
  const mk = (n: number, curIdx: number): string[] => [
    `Task list (0/${n}):`,
    ...Array.from({ length: n }, (_, i) => `  ${i < curIdx ? "✓" : i === curIdx ? "▶" : "☐"} STEP${String(i + 1).padStart(2, "0")}`),
  ];
  // 21 items, current = #1 → header + STEP01..05 + "+16 more" = 8 rows; deep items never painted
  const w0 = windowTodoLines(mk(21, 0), 8, t);
  assert.equal(w0.length, 7); // header + 5 items + "+16 more" (no "done above" row when nothing is done)
  assert.ok(w0[0].startsWith("Task list") && w0[1].includes("STEP01") && w0.some((l) => l.includes("+16 more")));
  assert.ok(!w0.some((l) => l.includes("STEP15")), "deep items are windowed out");
  // current = #10 → "✓ done above" row appears, ▶ visible, tail counted
  const w10 = windowTodoLines(mk(21, 9), 8, t);
  assert.equal(w10.length, 8);
  assert.ok(w10[1].includes("done above") && w10.some((l) => l.includes("▶ STEP10")));
  // near the end → window pulls back so rows aren't wasted; ▶ still visible
  const w20 = windowTodoLines(mk(21, 20), 8, t);
  assert.ok(w20.some((l) => l.includes("▶ STEP21")));
  // short list → untouched
  const short = mk(4, 1);
  assert.deepEqual(windowTodoLines(short, 8, t), short);
});

test("renderTodos: glyphs + in_progress shows activeForm", () => {
  const out = stripAnsi(renderTodos(todos, makeTheme(true)));
  assert.match(out, /✓ Read config/);
  assert.match(out, /▶ Running tests/); // activeForm, not "Run tests"
  assert.ok(!out.includes("Run tests\n") && out.includes("Running tests"));
  assert.match(out, /☐ Write docs/);
  assert.match(renderTodos([], makeTheme(false)), /no tasks/);
});

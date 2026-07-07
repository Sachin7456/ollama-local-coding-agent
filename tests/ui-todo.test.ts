// Auto-tests: pure todo checklist model + renderer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { renderTodos, todoSummary, latestTodoList, type Todo } from "../src/ui/todo.ts";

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

test("renderTodos: glyphs + in_progress shows activeForm", () => {
  const out = stripAnsi(renderTodos(todos, makeTheme(true)));
  assert.match(out, /✓ Read config/);
  assert.match(out, /▶ Running tests/); // activeForm, not "Run tests"
  assert.ok(!out.includes("Run tests\n") && out.includes("Running tests"));
  assert.match(out, /☐ Write docs/);
  assert.match(renderTodos([], makeTheme(false)), /no tasks/);
});

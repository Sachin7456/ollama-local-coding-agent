// Auto-tests: pure multi-agent dashboard aggregation + renderer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardTotals, renderDashboard, renderSubagentPanel, type AgentStat } from "../src/ui/dashboard.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi, stringWidth } from "../src/ui/width.ts";

const agents: AgentStat[] = [
  { label: "reviewer", tokens: 1500, done: true },
  { label: "fixer", tokens: 800, done: false },
];

test("dashboardTotals: done/total + summed tokens", () => {
  assert.deepEqual(dashboardTotals(agents), { done: 1, total: 2, tokens: 2300 });
});

test("renderDashboard: header totals + per-agent rows", () => {
  const out = stripAnsi(renderDashboard(agents, makeTheme(true)));
  assert.match(out, /agents 1\/2 · 2\.3k tok total/);
  assert.match(out, /✓ reviewer\s+1\.5k tok/);
  assert.match(out, /● fixer\s+800 tok/);
});

test("renderSubagentPanel: header, running ▸ / done ✓, tokens or …, task truncated to width, empty→[]", () => {
  assert.deepEqual(renderSubagentPanel([], 80), []);
  const rows = renderSubagentPanel(
    [
      { label: "worker#1", task: "Add a comment to index.html", tokens: 1200, done: false },
      { label: "worker#2", task: "x".repeat(200), tokens: 0, done: false },
      { label: "worker#3", task: "Wire the calculator", tokens: 1500, done: true },
    ],
    80,
    makeTheme(true),
  ).map((l) => stripAnsi(l));
  assert.match(rows[0], /subagents \(1\/3\):/);
  assert.match(rows[1], /▸ worker#1\s+Add a comment to index\.html · 1\.2k tok/);
  assert.match(rows[2], /▸ worker#2/);
  assert.match(rows[2], /…/); // no tokens yet → the running ellipsis, and the long task is truncated
  assert.ok(stringWidth(rows[2]) <= 80, "row fits the width (long task truncated)");
  assert.match(rows[3], /✓ worker#3\s+Wire the calculator · 1\.5k tok/);
});

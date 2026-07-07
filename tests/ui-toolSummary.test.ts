import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeToolRun, isAggregatableTool, foldsIntoSummary, isShellTool, isShellSuccess, shellResultSummary } from "../src/ui/toolSummary.ts";

test("isShellSuccess: only exit 0 (no timeout) collapses; a failure/timeout stays visible", () => {
  assert.equal(isShellSuccess("exit code: 0\nhello"), true);
  assert.equal(isShellSuccess("exit code: 0\n(no output)"), true);
  assert.equal(isShellSuccess("exit code: 1\nboom"), false); // a failed command must NOT collapse (would hide it)
  assert.equal(isShellSuccess("exit code: 127\ncommand not found"), false);
  assert.equal(isShellSuccess("timed out after 5000ms; exit code: 0\n…"), false); // a timeout is not a success
  assert.equal(isShellSuccess("Error running bash: …"), false);
});

test("shellResultSummary: receipt counts REAL output only — strips the `exit code:` framing (UI-1 flood fix)", () => {
  assert.equal(isShellTool("powershell"), true);
  assert.equal(isShellTool("bash"), true);
  assert.equal(isShellTool("read_file"), false);
  // real framed content: the `exit code: 0` header must NOT be counted as a line (this was the "4 lines for 3" bug)
  assert.equal(shellResultSummary("Get-ChildItem", "exit code: 0\na\nb\nc"), "ran Get-ChildItem — 3 lines");
  assert.equal(shellResultSummary("ls", "exit code: 0\nonly one line"), "ran ls — 1 line");
  assert.equal(shellResultSummary("mkdir x", "exit code: 0\n(no output)"), "ran mkdir x — no output");
  assert.equal(shellResultSummary("", "exit code: 0\nx"), "ran command — 1 line"); // empty label fallback
  assert.ok(shellResultSummary("x".repeat(80), "exit code: 0\ny").startsWith("ran " + "x".repeat(59) + "…")); // long cmd truncated
});

test("foldsIntoSummary: plain successes fold; refusals / no-ops / errors do NOT (they keep their own line)", () => {
  assert.equal(foldsIntoSummary("read_file", "…file contents…"), true);
  assert.equal(foldsIntoSummary("remember", "Remembered: the user prefers X"), true);
  assert.equal(foldsIntoSummary("recall", "1 fact: …"), true);
  // must NOT fold — the content carries a message the user must see (BUG 1: a folded refusal miscounts + hides it)
  assert.equal(foldsIntoSummary("remember", "Refused: that looks like a credential/API key — keep secrets in .env"), false);
  assert.equal(foldsIntoSummary("recall", "No facts remembered yet."), false);
  assert.equal(foldsIntoSummary("recall", 'No remembered facts match "x".'), false);
  assert.equal(foldsIntoSummary("read_file", "Error: not found"), false);
  assert.equal(foldsIntoSummary("grep", "matches"), false); // a non-aggregatable tool never folds
});

test("isAggregatableTool: only the silent tools (read + memory) fold in", () => {
  assert.equal(isAggregatableTool("read_file"), true);
  assert.equal(isAggregatableTool("recall"), true);
  assert.equal(isAggregatableTool("remember"), true);
  // detail-carrying tools are NOT aggregated (they keep their own line)
  assert.equal(isAggregatableTool("write_file"), false);
  assert.equal(isAggregatableTool("edit_file"), false);
  assert.equal(isAggregatableTool("grep"), false);
  assert.equal(isAggregatableTool("bash"), false);
  assert.equal(isAggregatableTool("todo_write"), false);
});

test("summarizeToolRun: counts + pluralizes, first-appearance order", () => {
  const run = [
    { tool: "read_file" },
    { tool: "recall" },
    { tool: "read_file" },
    { tool: "remember" },
    { tool: "read_file" },
    { tool: "remember" },
  ];
  // read x3, recall x1, remember x2 — order: read appeared first, then recall, then remember
  assert.equal(summarizeToolRun(run), "read 3 files · recalled 1 memory · wrote 2 memories");
});

test("summarizeToolRun: singular vs plural nouns", () => {
  assert.equal(summarizeToolRun([{ tool: "read_file" }]), "read 1 file");
  assert.equal(summarizeToolRun([{ tool: "recall" }]), "recalled 1 memory");
  assert.equal(summarizeToolRun([{ tool: "remember" }, { tool: "remember" }]), "wrote 2 memories");
});

test("summarizeToolRun: ignores non-aggregatable tools; empty run → empty string", () => {
  assert.equal(summarizeToolRun([{ tool: "grep" }, { tool: "bash" }]), "");
  assert.equal(summarizeToolRun([]), "");
  // mixed: only the read folds; grep is ignored here (it keeps its own line at the call site)
  assert.equal(summarizeToolRun([{ tool: "read_file" }, { tool: "grep" }]), "read 1 file");
});

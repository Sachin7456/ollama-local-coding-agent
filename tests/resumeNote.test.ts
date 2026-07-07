import { test } from "node:test";
import assert from "node:assert/strict";
import { buildResumeNote, resumePreface, goOnHardCap } from "../src/state/resumeNote.ts";

test("goOnHardCap: /GoOn 'complete' is 10× the budget but capped at 200 (a stuck model still taps out)", () => {
  assert.equal(goOnHardCap(25), 200); // 10×25=250 → capped to 200
  assert.equal(goOnHardCap(5), 50); // 10×5=50, under the cap
  assert.equal(goOnHardCap(1), 10); // 10×1=10
  assert.equal(goOnHardCap(200), 200); // already at the cap
  assert.equal(goOnHardCap(0), 1); // non-positive guarded → at least 1 (never 0)
  assert.ok(goOnHardCap(1000) === 200); // never above 200 regardless
});

test("buildResumeNote: uses the model's last words + the last tool it was running", () => {
  const note = buildResumeNote([
    { role: "user", content: "build the app" },
    { role: "assistant", content: "DONE: entity + repo. NEXT: the controller." , tool_calls: [{ id: "1", type: "function", function: { name: "write_file", arguments: { path: "src/UserController.java" } } }] },
    { role: "tool", content: "exit code: 0\nok", tool_name: "write_file" },
  ] as never);
  assert.match(note, /DONE: entity \+ repo\. NEXT: the controller\./);
  assert.match(note, /\[was running: write_file src\/UserController\.java\]/);
});

test("buildResumeNote: a tool-only tail (no assistant text) still derives a note", () => {
  const note = buildResumeNote([
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "bash", arguments: { command: "mvn -q package" } } }] },
  ] as never);
  assert.match(note, /no summary/);
  assert.match(note, /\[was running: bash mvn -q package\]/);
});

test("buildResumeNote: long model text is trimmed to a short line", () => {
  const long = "x".repeat(500);
  const note = buildResumeNote([{ role: "assistant", content: long }] as never);
  assert.ok(note.length <= 240, `note should be short, got ${note.length}`);
});

test("buildResumeNote: scrubs a secret in the note (it is persisted AND re-injected — must never carry a key)", () => {
  const key = "sk-" + "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0";
  const note = buildResumeNote([
    { role: "assistant", content: `wired the client with API key ${key} — NEXT: the controller` },
    { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "bash", arguments: { command: `curl -H "authorization: Bearer ${key}"` } } }] },
  ] as never);
  assert.ok(!note.includes(key), `the raw secret must be masked out of the resume note, got: ${note}`);
});

test("resumePreface: tells the model to continue, not restart", () => {
  const p = resumePreface("DONE: X · NEXT: Y");
  assert.match(p, /Resuming/);
  assert.match(p, /do NOT restart/i);
  assert.ok(p.includes("DONE: X · NEXT: Y"));
});

// Auto-tests: the M15 deterministic verify gate — the pure decision + the failure-feedback message.
// The loop that drives runShell + re-runs the task lives in main.ts and is covered by the Tier-2 pty E2E.

import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyOutcome, formatVerifyFailure, VERIFY_MAX_ATTEMPTS } from "../src/agent/verify.ts";

test("verifyOutcome: a zero exit always passes, whatever continuations were spent", () => {
  assert.equal(verifyOutcome(0, 0), "pass");
  assert.equal(verifyOutcome(0, VERIFY_MAX_ATTEMPTS), "pass");
  assert.equal(verifyOutcome(0, VERIFY_MAX_ATTEMPTS + 5), "pass");
});

test("verifyOutcome: a non-zero exit retries until the continuation cap, then gives up", () => {
  assert.equal(verifyOutcome(1, 0), "retry");
  assert.equal(verifyOutcome(1, VERIFY_MAX_ATTEMPTS - 1), "retry"); // last allowed continuation
  assert.equal(verifyOutcome(1, VERIFY_MAX_ATTEMPTS), "giveup"); // cap reached
  assert.equal(verifyOutcome(137, VERIFY_MAX_ATTEMPTS + 1), "giveup");
});

test("verifyOutcome: a lower explicit cap gives up sooner", () => {
  assert.equal(verifyOutcome(1, 0, 1), "retry");
  assert.equal(verifyOutcome(1, 1, 1), "giveup");
  assert.equal(verifyOutcome(1, 0, 0), "giveup"); // zero continuations allowed → immediate give up
});

test("formatVerifyFailure: wraps the command + exit code + captured output in a fix instruction", () => {
  const msg = formatVerifyFailure("npm test", { stdout: "2 tests failing", stderr: "", code: 1, timedOut: false });
  assert.match(msg, /verification command failed:\s+npm test/);
  assert.match(msg, /exit code: 1/);
  assert.ok(msg.includes("2 tests failing"), "the captured output must be included so the model can act on it");
  assert.match(msg, /Fix the underlying cause/);
  assert.match(msg, /Do not silence or skip/i);
});

test("formatVerifyFailure: stderr is surfaced alongside stdout", () => {
  const msg = formatVerifyFailure("make build", { stdout: "", stderr: "linker error: undefined symbol", code: 2, timedOut: false });
  assert.match(msg, /exit code: 2/);
  assert.ok(msg.includes("linker error: undefined symbol"), "stderr content is carried into the feedback");
});

test("formatVerifyFailure: keeps the TAIL of a long log (a test runner prints its failure summary last)", () => {
  const noise = "PASS ok\n".repeat(6000); // ~48000 chars of passing noise (> the 30000 cap)
  const summary = "FAIL: assertion X failed — THIS is what the model must fix";
  const msg = formatVerifyFailure("npm test", { stdout: noise + summary, stderr: "", code: 1, timedOut: false });
  assert.ok(msg.includes(summary), "the tail (real failure) must survive truncation, not the leading passing noise");
  assert.match(msg, /truncated/);
});

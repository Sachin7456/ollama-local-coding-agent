// Deterministic post-task verification gate (M15). After a task completes, run a user-supplied shell command
// (tests / build / lint). A non-zero exit is fed back to the agent as a new user turn so it can fix the cause,
// bounded to a few forced continuations. Model-free — running the real check is a stronger, cheaper verifier than
// asking a small model to grade its own work.

import { formatShellOutput, type ExecResult } from "../tools/tools.ts";

// ponytail: fixed cap + timeout. If a project needs to tune these, promote to env (QWEN_HARNESS_VERIFY_*) later —
// no config until someone actually needs it.
export const VERIFY_MAX_ATTEMPTS = 3; // max forced fix-continuations before giving up (so ≤4 command runs total)
export const VERIFY_TIMEOUT_MS = 600_000; // 10 min — a real test/build suite is slow; a preflight-style few-second cap would be wrong

export type VerifyOutcome = "pass" | "retry" | "giveup";

/**
 * Pure decision for the gate: given the command's exit code and how many fix-continuations have ALREADY been spent,
 * decide what to do next. Exit 0 always passes; otherwise retry until the cap is reached, then give up.
 */
export function verifyOutcome(
  exitCode: number,
  continuationsSpent: number,
  maxAttempts: number = VERIFY_MAX_ATTEMPTS,
): VerifyOutcome {
  if (exitCode === 0) return "pass";
  return continuationsSpent < maxAttempts ? "retry" : "giveup";
}

/** The user-turn text fed back to the agent when the command fails: a fix instruction wrapped around the captured output. */
export function formatVerifyFailure(
  command: string,
  result: ExecResult,
  timeoutMs: number = VERIFY_TIMEOUT_MS,
): string {
  return (
    `The verification command failed:  ${command}\n\n` +
    `${formatShellOutput(result, timeoutMs, "tail")}\n\n` + // tail: the failure summary is at the END of a test/build log
    `Fix the underlying cause, then it will be run again. Do not silence or skip the check.`
  );
}

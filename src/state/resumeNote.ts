// resumeNote — PURE: when a run stops BEFORE finishing (turn limit / loop / circuit breaker), build a SHORT
// "where was I" note from the conversation so a later rerun can CONTINUE instead of restart. No I/O.

import type { ChatMessage } from "../model/ollamaClient.ts";
import { maskSecrets } from "../ui/secretMask.ts";

/** Pick one human-meaningful arg (a path / command / target) from a tool_call's arguments, for the "was running" hint. */
function firstArg(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const o = args as Record<string, unknown>;
  for (const k of ["path", "file_path", "command", "cmd", "file", "pattern"]) {
    if (typeof o[k] === "string" && o[k]) return String(o[k]).slice(0, 80);
  }
  return "";
}

/**
 * The model's own last words (its status/plan) + the last tool it was invoking, trimmed to a short line. Hybrid:
 * uses the model's writing when present, else auto-derives from the pending tool call.
 */
export function buildResumeNote(messages: ChatMessage[]): string {
  let text = "";
  let pending = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!text && m.role === "assistant" && m.content && m.content.trim()) text = m.content.trim();
    if (!pending && m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const c = m.tool_calls[m.tool_calls.length - 1] as { function?: { name?: string; arguments?: unknown } };
      const a = firstArg(c.function?.arguments);
      pending = `${c.function?.name ?? "tool"}${a ? " " + a : ""}`;
    }
    if (text && pending) break;
  }
  const head = text ? text.replace(/\s+/g, " ").slice(0, 240) : "(work was in progress; no summary was written)";
  // Mask HERE, not at the call site — the note is persisted AND re-injected into a future prompt, so the secret-scrub
  // guarantee must live in the function itself (a caller can't accidentally drop it).
  return maskSecrets(pending ? `${head} [was running: ${pending}]` : head);
}

/** The turn ceiling for /GoOn "complete" (keep going until done): 10× the budget, but never above 200 — so even a
 *  stuck model that never finishes still taps out and saves a note instead of looping forever. */
export function goOnHardCap(maxTurns: number): number {
  return Math.min(200, Math.max(maxTurns * 10, maxTurns > 0 ? maxTurns : 1));
}

/** The preface injected into the first user message after resuming a tapped-out session (once, then cleared). */
export function resumePreface(note: string): string {
  return `[Resuming a task that hit the turn limit last time. Where you left off — ${note}. Continue from there; do NOT restart work already done.]`;
}

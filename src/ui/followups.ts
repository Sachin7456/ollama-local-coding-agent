// followups — after a turn, ask the model for a few SHORT "what you might do next" prompts, so the composer can
// offer them instead of replaying random old history. Best-effort: any failure yields no suggestions (the ghost
// text just falls back to history). The parse is pure + unit-tested; the model call is thin.

import type { ChatMessage } from "../model/ollamaClient.ts";

/** Turn the model's raw reply into up to `max` clean one-line suggestions. Pure. */
export function parseFollowUps(raw: string, max = 3): string[] {
  const out: string[] = [];
  for (const rawLine of raw.split("\n")) {
    let s = rawLine.trim();
    if (!s) continue;
    s = s.replace(/^[-*•]\s+/, ""); // bullet
    s = s.replace(/^\d+[.)]\s+/, ""); // "1. " / "2) "
    s = s.replace(/^["'`]|["'`]$/g, "").trim(); // stray quotes
    if (s.length < 2 || s.length > 80) continue; // skip empties + rambling lines (not real suggestions)
    if (/[.!?]$/.test(s) && s.split(/\s+/).length > 10) continue; // a full sentence → probably prose, not a prompt
    if (!out.some((e) => e.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** The compact prompt that elicits next-step suggestions from the recent conversation. Pure. */
export function buildFollowUpMessages(history: ChatMessage[]): ChatMessage[] {
  const recent = history
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-4)
    .map((m) => `${m.role}: ${(m.content as string).slice(0, 600)}`)
    .join("\n");
  return [
    {
      role: "system",
      content:
        "You propose what the USER might want to do NEXT in this coding session. Reply with EXACTLY three short " +
        "imperative suggestions, one per line, no numbering, no explanation. Each ≤ 8 words (e.g. 'Add dark mode " +
        "toggle', 'Write tests for it', 'Make it mobile-responsive'). Only the three lines.",
    },
    { role: "user", content: `Recent conversation:\n${recent}\n\nThree next-step suggestions:` },
  ];
}

export interface FollowUpDeps {
  chat: (messages: ChatMessage[]) => Promise<string>; // injected model call (returns raw text)
}

/** Generate up to 3 next-step suggestions from the conversation. Best-effort → [] on any error. */
export async function generateFollowUps(deps: FollowUpDeps, history: ChatMessage[]): Promise<string[]> {
  if (history.length === 0) return [];
  try {
    const raw = await deps.chat(buildFollowUpMessages(history));
    return parseFollowUps(raw);
  } catch {
    return [];
  }
}

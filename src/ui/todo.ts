// todo — a PURE checklist model + renderer (SRP: state + display; no I/O). Three lifecycle states; the in-progress
// item shows its `activeForm` ("Running tests") while pending/completed show `content` ("Run tests"). Backs an
// agent-driven task list / `/todo`; the live pinned panel (Ctrl+T) is wired later. Unit-testable — no terminal.

import { type Theme, makeTheme } from "./theme.ts";
import type { ChatMessage } from "../model/ollamaClient.ts";

export type TodoStatus = "pending" | "in_progress" | "completed";

/** The most recent todo_write checklist in a conversation (its rendered result string), or null — so a resumed or
 *  continued task can re-pin the checklist with its done/pending state instead of a blank footer. */
export function latestTodoList(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "tool" || m.tool_name !== "todo_write" || typeof m.content !== "string") continue;
    // A tool result is stored in history WRAPPED (`<tool_output>\n…\n</tool_output>`); the footer renderer wants the
    // bare `Task list…` string, so unwrap it (and re-check Error AFTER unwrapping — an errored list never re-pins).
    const s = m.content.replace(/^<tool_output>\n?/, "").replace(/\n?<\/tool_output>$/, "").trim();
    if (s && !s.startsWith("Error")) return s;
  }
  return null;
}

export interface Todo {
  content: string; // shown when pending/completed
  status: TodoStatus;
  activeForm?: string; // shown when in_progress (falls back to content)
}

const GLYPH: Record<TodoStatus, string> = { pending: "☐", in_progress: "▶", completed: "✓" };

/** "2/5" — completed / total. */
export function todoSummary(todos: Todo[]): string {
  const done = todos.filter((t) => t.status === "completed").length;
  return `${done}/${todos.length}`;
}

/**
 * Window an already-rendered checklist to at most `maxRows` lines for the PINNED footer — a long list (20+ items)
 * would otherwise make the footer taller than the viewport, where the in-place erase can't reach (each repaint then
 * strands a stale frame into scrollback). Keeps the header + the slice around the current ▶ item, and shows what's
 * hidden as dim "✓ N done above" / "… +N more" rows. Pure; lines arrive already colorized (match on the glyphs).
 */
export function windowTodoLines(lines: string[], maxRows: number, theme: Theme = makeTheme(false)): string[] {
  if (lines.length <= maxRows || maxRows < 4) return lines.slice(0, Math.max(1, maxRows));
  const header = lines[0]; // "Task list (x/y):"
  const items = lines.slice(1);
  const cur = Math.max(0, items.findIndex((l) => l.includes("▶"))); // -1 (none in progress) → window from the top
  const room = maxRows - 3; // header + up to two hidden-count rows
  const start = Math.min(cur, Math.max(0, items.length - room)); // show ▶ first; never waste rows past the end
  const visible = items.slice(start, start + room);
  const out = [header];
  if (start > 0) out.push(theme.dim(`  ✓ ${start} done above`));
  out.push(...visible);
  const rest = items.length - start - visible.length;
  if (rest > 0) out.push(theme.dim(`  … +${rest} more`));
  return out;
}

export function renderTodos(todos: Todo[], theme: Theme = makeTheme(false)): string {
  if (todos.length === 0) return theme.dim("  (no tasks)");
  return todos
    .map((t) => {
      const g = GLYPH[t.status];
      if (t.status === "completed") return `  ${theme.ok(g)} ${theme.dim(t.content)}`;
      if (t.status === "in_progress") return `  ${theme.accent(`${g} ${t.activeForm ?? t.content}`)}`;
      return `  ${theme.dim(g)} ${t.content}`;
    })
    .join("\n");
}

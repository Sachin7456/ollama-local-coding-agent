// First-run onboarding tips: a short, dim cheat-sheet of the highest-value comforts, shown ONCE (the first time the
// interactive REPL starts on this machine) and then never again. The tips text is pure/testable; the "have we shown
// it before?" flag is a marker file under the harness dir (thin I/O, same pattern as prefs/history).

import fs from "node:fs";
import path from "node:path";
import { harnessDir } from "../state/session.ts";
import { type Theme, makeTheme } from "./theme.ts";

/** File name (under the harness dir) whose presence means the tips were already shown. */
export const ONBOARD_MARKER = "onboarded";

function markerPath(): string {
  return path.join(harnessDir(), ONBOARD_MARKER);
}

/** True once the tips have been shown on this machine. A read error is treated as "not yet" (safe: shows tips). */
export function isOnboarded(): boolean {
  try {
    return fs.existsSync(markerPath());
  } catch {
    return false;
  }
}

/** Record that the tips were shown. Best-effort — a write failure just means they may show again next time. */
export function markOnboarded(): void {
  try {
    const file = markerPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "1");
  } catch {
    /* ignore — non-fatal */
  }
}

/** A grouped keyboard-shortcut + gesture reference (the `/keys` command / `?`). Pure. */
export function shortcutsHelp(theme: Theme = makeTheme(false)): string {
  const groups: [string, [string, string][]][] = [
    [
      "Editing",
      [
        ["→ / End / Tab", "accept the grey ghost-text suggestion"],
        ["Tab (empty line)", "cycle the model's next-step suggestions"],
        ["Ctrl+R", "search your command history"],
        ["Ctrl+Z / Ctrl+_", "undo / redo in the line"],
        ["Ctrl+S", "stash the draft (press again to restore)"],
        ["Esc Esc", "clear a non-empty line"],
      ],
    ],
    [
      "Modes & flow",
      [
        ["Shift+Tab", "cycle permission mode (default / acceptEdits / plan)"],
        ["Ctrl+C", "cancel the running task · clear the line · twice on empty = exit"],
        ["Ctrl+B / Ctrl+L", "redraw the screen (clears leftover junk)"],
        ["@name", "mention a file · /cmd — commands · !cmd — run a shell command"],
      ],
    ],
    [
      "Mouse (QWEN_HARNESS_MOUSE=1)",
      [
        ["double-click", "move the cursor"],
        ["Shift+drag", "select text natively at the prompt"],
        ["wheel", "scroll (native)"],
      ],
    ],
  ];
  const out: string[] = [theme.accent("Keyboard shortcuts & gestures")];
  for (const [title, rows] of groups) {
    out.push("", theme.dim(title));
    for (const [key, desc] of rows) out.push(`  ${theme.accent(key.padEnd(18))} ${theme.dim(desc)}`);
  }
  return out.join("\n");
}

/** The one-time tips block. Dim so it reads as a hint, not output. Plain when the theme is disabled. */
export function firstRunTips(theme: Theme = makeTheme(false)): string {
  const lines = [
    "Tips to get started:",
    "  •  type in plain English — the agent reads, edits and runs things for you",
    "  •  /help — all commands   ·   @ — mention a file   ·   ! — run a shell command",
    "  •  Shift+Tab — change permission mode   ·   Ctrl+R — search history",
    "  •  /model — switch model   ·   /resume — continue a past chat   ·   /cost — token usage",
    "  •  Esc cancels a menu   ·   Ctrl+C stops a task / clears the line (twice on empty = exit)",
  ];
  return lines.map((l) => theme.dim(l)).join("\n");
}

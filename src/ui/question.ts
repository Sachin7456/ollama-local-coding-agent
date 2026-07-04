// question — the LLM asks the USER a question (the ask_user tool). Single- or multi-choice, purely for INFO
// GATHERING (which API? which approach first?), always with a "type my own" custom answer so the user is never
// boxed in. Self-erasing: it leaves nothing in the transcript (the answer is echoed by the caller). DIP via
// io.ts so it's drivable with fakes. The answer-assembly is pure + unit-tested; the raw-mode rendering mirrors
// runSelect and isn't auto-tested.

import type { KeySource, Screen, Key } from "./io.ts";
import type { Theme } from "./theme.ts";
import { roundBox } from "./box.ts";
import { stringWidth, wrap } from "./width.ts";

export interface QuestionOption {
  label: string;
  description?: string;
}
export interface UserQuestion {
  question: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

/** Join the chosen option labels and any typed custom text into one answer string. Pure. */
export function assembleAnswer(selected: string[], custom: string): string {
  const parts = selected.filter((s) => s.trim());
  if (custom.trim()) parts.push(custom.trim());
  return parts.join(", ");
}

interface Deps {
  keys: KeySource;
  screen: Screen;
  theme: Theme;
}

const CUSTOM_LABEL = "✎ Something else (type it)";

/**
 * Ask the user `q` interactively and resolve their answer as a string (empty string if they cancel). Single-select
 * returns the chosen option (or a typed custom answer); multi-select toggles with Space and confirms with Enter.
 */
export function runQuestion(deps: Deps, q: UserQuestion): Promise<string> {
  const { keys, screen, theme } = deps;
  const options = (q.options ?? []).map((o) => o.label);
  const rows = [...options, CUSTOM_LABEL];
  const multi = Boolean(q.multiSelect);

  return new Promise<string>((resolve) => {
    let cursor = 0;
    const checked = new Set<number>();
    let mode: "choose" | "custom" = q.options && q.options.length ? "choose" : "custom";
    let custom = "";
    let lastRows = 0;
    let done = false;

    const boxOf = (): string => {
      const cols = Math.min(Math.max(30, screen.columns() - 2), 78);
      const bodyLines = wrap(q.question, cols - 4).split("\n");
      return roundBox(bodyLines.map((l) => theme.accent(l)).join("\n"), cols, theme);
    };

    const build = (): string => {
      const parts: string[] = [boxOf()];
      if (mode === "custom" && (!q.options || q.options.length === 0)) {
        parts.push(theme.dim("Type your answer, then Enter:"));
        parts.push(theme.accent("❯ ") + custom);
        parts.push(theme.dim("Enter submit · Esc cancel"));
        return parts.join("\n");
      }
      rows.forEach((label, i) => {
        const isCursor = i === cursor;
        const mark = multi ? (checked.has(i) ? theme.ok("[x] ") : "[ ] ") : isCursor ? theme.accent("❯ ") : "  ";
        const text = isCursor ? theme.accent(label) : label;
        const desc = i < options.length && q.options?.[i]?.description ? theme.dim(`  — ${q.options[i].description}`) : "";
        parts.push(`${multi ? (isCursor ? theme.accent("❯") : " ") + " " : ""}${mark}${text}${desc}`);
      });
      if (mode === "custom") {
        parts.push(theme.accent("❯ ") + custom + theme.dim("  (typing custom answer — Enter adds it)"));
      }
      parts.push(theme.dim(multi ? "↑/↓ move · Space toggle · Enter confirm · Esc cancel" : "↑/↓ move · Enter select · Esc cancel"));
      return parts.join("\n");
    };

    const paint = (): void => {
      screen.hideCursor();
      if (lastRows > 0) {
        screen.up(lastRows - 1);
        screen.clearBelow();
      }
      const content = build();
      screen.write(content);
      lastRows = content.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(stringWidth(l) / Math.max(1, screen.columns()))), 0);
    };

    const finish = (answer: string): void => {
      if (done) return;
      done = true;
      unsub();
      keys.stop();
      if (lastRows > 0) {
        screen.up(lastRows - 1);
        screen.clearBelow(); // collapse the whole question out of the transcript — the caller echoes the answer
      }
      screen.showCursor();
      resolve(answer);
    };

    const confirmMulti = (): void => {
      const labels = [...checked].filter((i) => i < options.length).sort((a, b) => a - b).map((i) => rows[i]);
      finish(assembleAnswer(labels, custom));
    };

    const onKey = (k: Key): void => {
      if (k.name === "escape" || (k.ctrl && k.name === "c")) return finish("");
      // Free-text capture (custom answer, or a no-option question)
      if (mode === "custom") {
        if (k.name === "return" || k.name === "enter") {
          if (multi) return confirmMulti(); // custom text becomes one more selected value
          return finish(assembleAnswer([], custom));
        }
        if (k.name === "backspace") {
          custom = custom.slice(0, -1);
          return paint();
        }
        if (k.sequence && k.sequence.length === 1 && !k.ctrl && !k.meta) {
          custom += k.sequence;
          return paint();
        }
        return;
      }
      // Choice navigation
      if (k.name === "up") {
        cursor = (cursor - 1 + rows.length) % rows.length;
        return paint();
      }
      if (k.name === "down") {
        cursor = (cursor + 1) % rows.length;
        return paint();
      }
      if (multi && (k.name === "space" || k.sequence === " ")) {
        if (cursor === options.length) {
          mode = "custom"; // toggling the "Something else" row opens the text field
          return paint();
        }
        if (checked.has(cursor)) checked.delete(cursor);
        else checked.add(cursor);
        return paint();
      }
      if (k.name === "return" || k.name === "enter") {
        if (multi) return confirmMulti();
        if (cursor === options.length) {
          mode = "custom"; // "Something else" chosen → capture free text
          return paint();
        }
        return finish(rows[cursor]);
      }
    };

    const unsub = keys.onKey(onKey);
    keys.start();
    screen.hideCursor();
    paint();
  });
}

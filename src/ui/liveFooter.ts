// liveFooter — Ink-style "committed scrollback ABOVE + a footer redrawn in place at the bottom". No DECSTBM scroll
// region (that proved terminal-fragile). The footer is always the LAST thing on screen, so we erase it by moving to
// its top and clearing downward (safe — nothing lives below it), print committed output there, then redraw the footer
// beneath. Every frame is wrapped in Synchronized Output (DEC mode 2026) so it lands atomically → no flicker/tearing.
// Native scrollback + copy keep working. Only the injected Screen touches the terminal (DIP); the height math is testable.

import type { Screen } from "./io.ts";
import { stringWidth, truncateToWidth } from "./width.ts";

export class LiveFooter {
  private height = 0; // display rows the footer currently occupies
  private lines: string[] = [];
  private readonly screen: Screen;
  private readonly onCommit: ((text: string) => void) | null;
  constructor(screen: Screen, onCommit?: (text: string) => void) {
    this.screen = screen;
    this.onCommit = onCommit ?? null; // e.g. a ScrollTail recorder, so a resize reset can replay the transcript
  }

  // Cap every footer line ONE cell short of the terminal width. A line that reaches the full width puts the cursor
  // in the "pending wrap" column, and terminals disagree on what that means (Windows ConPTY moves it) — which
  // desyncs the erase math and leaves stale frames behind (spinner "jitter"). cols-1 sidesteps the wrap column.
  private fit(line: string): string {
    return truncateToWidth(line, Math.max(1, this.screen.columns() - 1));
  }

  private displayRows(content: string): number {
    const cols = Math.max(1, this.screen.columns());
    let r = 0;
    for (const l of content.split("\n")) r += Math.max(1, Math.ceil(stringWidth(l) / cols));
    return r;
  }
  // Move the cursor to the footer's top-left and erase it. The footer is the last thing on screen, so clearing
  // downward only touches the footer — the scrollback above is never wiped.
  private eraseToTop(): void {
    if (this.height > 1) this.screen.up(this.height - 1);
    this.screen.cursorTo(0);
    this.screen.clearDown();
  }

  /** Redraw the footer in place (spinner tick / status / composer change). */
  set(lines: string[]): void {
    this.screen.beginSync();
    this.screen.hideCursor();
    this.eraseToTop();
    // HARD CAP: the footer must NEVER be taller than the viewport — eraseToTop moves up with CSI-A, which CLAMPS at
    // the viewport top, so any overflow row scrolls into scrollback where it can never be erased (each repaint then
    // strands a full stale frame — the "infinite checklist" flood). Drop lines from the TOP (the bottom rows are the
    // composer/status — the ones that must stay live). -1 keeps the cursor off the last-row pending-wrap column.
    let fitted = lines.map((l) => this.fit(l));
    const maxRows = Math.max(1, this.screen.rows() - 1);
    while (fitted.length > 1 && this.displayRows(fitted.join("\n")) > maxRows) fitted = fitted.slice(1);
    this.lines = fitted;
    const content = this.lines.join("\n");
    this.screen.write(content);
    this.height = this.displayRows(content);
    this.screen.endSync();
  }

  /** Print `text` as committed scrollback ABOVE the footer, then redraw the footer beneath it. */
  commit(text: string): void {
    if (this.onCommit) this.onCommit(text); // record BEFORE painting — the replay log must never miss a line
    this.screen.beginSync();
    this.screen.hideCursor();
    this.eraseToTop(); // cursor now sits where the footer began
    this.screen.write(text.endsWith("\n") ? text : text + "\n"); // committed line(s) → scrollback
    const content = this.lines.join("\n");
    this.screen.write(content); // redraw the footer below the new output
    this.height = this.displayRows(content);
    this.screen.endSync();
  }

  /** The screen was cleared externally (width-resize clean-slate) — forget the painted rows. */
  invalidate(): void {
    this.height = 0;
  }

  /** Remove the footer entirely (before handing control back to the plain composer). */
  clear(): void {
    this.screen.beginSync();
    this.eraseToTop();
    this.screen.endSync();
    this.height = 0;
    this.lines = [];
    this.screen.showCursor();
  }
}

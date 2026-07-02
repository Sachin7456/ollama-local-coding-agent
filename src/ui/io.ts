// UI I/O abstractions (SOLID: ISP + DIP). The interactive layer depends on these small interfaces — NOT on Node's
// tty/stdout directly — so the input controller, editor, menus and spinner are unit-testable with fakes (no real
// terminal). Concrete Node implementations live in keys.ts (KeySource) and screen.ts (Screen); tests supply fakes.

import type { MouseEvent } from "./mouse.ts";

/** A normalized keypress (superset of Node's readline keypress `key` object). */
export interface Key {
  sequence: string; // raw bytes for this key (a printable char is its own sequence)
  name?: string; // "return" | "backspace" | "up" | "left" | "escape" | "a" | ... (undefined for some seqs)
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

/** A source of key events (raw-mode). One job: turn stdin into normalized Key events. */
export interface KeySource {
  start(): void; // enable raw mode + keypress emission (no-op when not a TTY)
  stop(): void; // restore the terminal
  /** Subscribe to key events; returns an unsubscribe fn. */
  onKey(handler: (k: Key) => void): () => void;
  /** Subscribe to bracketed-paste blocks (whole paste as one string); returns an unsubscribe fn. */
  onPaste(handler: (text: string) => void): () => void;
  /** Optional: subscribe to mouse events (SGR-1006). Present only on sources that support it. */
  onMouse?(handler: (e: MouseEvent) => void): () => void;
  /** Optional: turn mouse reporting on/off (opt-in; keeps native text-selection working by default). */
  enableMouse?(): void;
  disableMouse?(): void;
}

/** A drawable surface. One job: write bytes + move/clear the cursor for transient-region repaints. */
export interface Screen {
  columns(): number;
  rows(): number;
  write(s: string): void;
  /** Move to column 0 and erase this row + everything below it (used before repainting a transient region). */
  clearBelow(): void;
  /** Move the cursor up `n` rows (0 = no-op). */
  up(n: number): void;
  /** Move the cursor by (dx, dy): dy<0 up, dy>0 down; dx<0 left, dx>0 right (0,0 = no-op). */
  moveCursor(dx: number, dy: number): void;
  /** Move the cursor to absolute column `col` (0-based) on the current row. */
  cursorTo(col: number): void;
  /** Absolute cursor position (1-based row + column). */
  place(row: number, col: number): void;
  /** Confine scrolling to rows [top, bottom] (1-based) — DECSTBM. Used to pin a bottom footer. */
  scrollRegion(top: number, bottom: number): void;
  /** Reset the scrolling region to the whole screen. */
  resetRegion(): void;
  /** Erase from the cursor to the end of the screen. */
  clearDown(): void;
  /** Move to column 0 and erase ONLY the current line (does not touch rows below — safe under a pinned footer). */
  clearLine(): void;
  /** Begin a synchronized frame (DEC mode 2026): the terminal shows the last frame until endSync — tear/flicker-free. */
  beginSync(): void;
  /** End a synchronized frame — the batched updates land atomically. No-op on terminals that don't support it. */
  endSync(): void;
  hideCursor(): void;
  showCursor(): void;
  /** Optional: subscribe to terminal-resize (SIGWINCH) events so the caller can re-layout; returns unsubscribe. */
  onResize?(handler: () => void): () => void;
}

/** Injectable time source (spinner elapsed + pause accounting) — keeps timing logic testable. */
export interface Clock {
  now(): number;
}

// NodeScreen — the real Screen: writes to stdout and moves/clears the cursor for transient-region repaints, using
// readline's cursor helpers (cursorTo/moveCursor/clearScreenDown). Only this module touches stdout cursor control
// (SRP). Append-only philosophy: we only ever repaint the CURRENT region (input/menu/spinner), never scrollback.

import readline from "node:readline";
import { stdout } from "node:process";
import type { Screen } from "./io.ts";

export class NodeScreen implements Screen {
  columns(): number {
    return stdout.columns && stdout.columns > 0 ? stdout.columns : 80;
  }
  rows(): number {
    return stdout.rows && stdout.rows > 0 ? stdout.rows : 24;
  }
  write(s: string): void {
    stdout.write(s);
  }
  clearBelow(): void {
    readline.cursorTo(stdout, 0);
    readline.clearScreenDown(stdout);
  }
  up(n: number): void {
    if (n > 0) readline.moveCursor(stdout, 0, -n);
  }
  moveCursor(dx: number, dy: number): void {
    if (dx !== 0 || dy !== 0) readline.moveCursor(stdout, dx, dy);
  }
  cursorTo(col: number): void {
    readline.cursorTo(stdout, Math.max(0, col));
  }
  place(row: number, col: number): void {
    stdout.write(`\x1b[${Math.max(1, row)};${Math.max(1, col)}H`);
  }
  scrollRegion(top: number, bottom: number): void {
    stdout.write(`\x1b[${Math.max(1, top)};${Math.max(1, bottom)}r`);
  }
  resetRegion(): void {
    stdout.write("\x1b[r");
  }
  clearDown(): void {
    readline.clearScreenDown(stdout);
  }
  clearLine(): void {
    readline.cursorTo(stdout, 0);
    readline.clearLine(stdout, 0);
  }
  beginSync(): void {
    stdout.write("\x1b[?2026h"); // begin synchronized update (harmless no-op if unsupported)
  }
  endSync(): void {
    stdout.write("\x1b[?2026l"); // end synchronized update → frame lands atomically
  }
  hideCursor(): void {
    stdout.write("\x1b[?25l");
  }
  showCursor(): void {
    stdout.write("\x1b[?25h");
  }
  onResize(handler: () => void): () => void {
    stdout.on("resize", handler); // Node emits "resize" on SIGWINCH for a TTY stdout
    return () => stdout.off("resize", handler);
  }
}

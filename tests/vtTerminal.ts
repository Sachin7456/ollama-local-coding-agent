// Headless VT-grid terminal — Tier-1 test harness (zero-dep). Consumes the raw ANSI byte stream our UI emits and
// reconstructs the SCREEN GRID + scrollback, so tests can assert "what the user actually sees" (box integrity,
// wrapping/overflow, footer position, cursor row/col, output-flood) WITHOUT a real terminal. This is the in-process
// equivalent of the PTY-+-headless-xterm recipe every TUI test framework uses — but we already own the byte stream
// (io.ts fake Screen / render strings), so no PTY is needed.
//
// Scope: the subset our output uses — printable text (width-aware, wide chars = 2 cells), autowrap, \r \n \t \b,
// CSI cursor moves (CUP/CUU/CUD/CUF/CUB/CHA/VPA), ED/EL erase, SGR (consumed, not styled), OSC (consumed), and
// DECSTBM (best-effort). Private mode sets (mouse, bracketed paste, alt-screen, sync) are consumed and ignored.
// Documented simplifications: \n is treated as CR+LF (matches console.log/ONLCR, which is how render strings reach
// the screen); zero-width combining marks are skipped; overwriting half of a wide char is not emulated.

import { charWidth } from "../src/ui/width.ts";

const CONT = ""; // right half of a wide char — occupies a cell, renders as nothing
const SPACE = " ";

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

export class VTerminal {
  cols: number;
  rows: number;
  private grid: string[][];
  private scroll: string[] = [];
  private cx = 0;
  private cy = 0;
  private savedCx = 0;
  private savedCy = 0;
  private pendingWrap = false;
  private top = 0;
  private bottom: number;
  private state: "ground" | "esc" | "escInt" | "csi" | "osc" | "oscEsc" = "ground";
  private csiBuf = "";

  constructor(opts: { cols?: number; rows?: number } = {}) {
    this.cols = Math.max(1, opts.cols ?? 80);
    this.rows = Math.max(1, opts.rows ?? 24);
    this.bottom = this.rows - 1;
    this.grid = Array.from({ length: this.rows }, () => this.blankRow());
  }

  private blankRow(): string[] {
    return new Array(this.cols).fill(SPACE);
  }

  /** Feed a chunk of terminal output (may contain ANSI escapes; chunks may split a sequence — state persists). */
  feed(s: string): void {
    for (const ch of s) {
      const code = ch.codePointAt(0) ?? 0;
      switch (this.state) {
        case "ground":
          if (ch === "\x1b") this.state = "esc";
          else if (code < 0x20 || code === 0x7f) this.control(ch);
          else this.putChar(ch, code);
          break;
        case "esc":
          if (ch === "[") { this.state = "csi"; this.csiBuf = ""; }
          else if (ch === "]") this.state = "osc";
          else if (ch === "7") { this.save(); this.state = "ground"; }
          else if (ch === "8") { this.restore(); this.state = "ground"; }
          else if (ch === "M") { this.reverseIndex(); this.state = "ground"; }
          else if (ch === "(" || ch === ")" || ch === "#" || ch === "%") this.state = "escInt";
          else this.state = "ground"; // unknown ESC x — consume x
          break;
        case "escInt":
          this.state = "ground"; // consume the single intermediate/charset byte
          break;
        case "csi":
          this.csiBuf += ch;
          if (code >= 0x40 && code <= 0x7e) { this.dispatchCsi(this.csiBuf); this.state = "ground"; }
          break;
        case "osc":
          if (ch === "\x07") this.state = "ground"; // BEL terminator
          else if (ch === "\x1b") this.state = "oscEsc";
          break;
        case "oscEsc":
          this.state = "ground"; // ST is ESC \ — either way the OSC ends here
          break;
      }
    }
  }

  private control(ch: string): void {
    if (ch === "\n") { this.cx = 0; this.pendingWrap = false; this.indexDown(); }
    else if (ch === "\r") { this.cx = 0; this.pendingWrap = false; }
    else if (ch === "\t") { this.cx = Math.min(this.cols, (Math.floor(this.cx / 8) + 1) * 8); this.pendingWrap = false; }
    else if (ch === "\b") { this.cx = Math.max(0, this.cx - 1); this.pendingWrap = false; }
    // bell / other C0 → ignore
  }

  private putChar(ch: string, code: number): void {
    const w = charWidth(code);
    if (w <= 0) return; // zero-width / combining — skipped (documented)
    if (this.pendingWrap) { this.cx = 0; this.pendingWrap = false; this.indexDown(); }
    if (this.cx + w > this.cols) { this.cx = 0; this.indexDown(); }
    this.grid[this.cy][this.cx] = ch;
    if (w === 2 && this.cx + 1 < this.cols) this.grid[this.cy][this.cx + 1] = CONT;
    this.cx += w;
    if (this.cx >= this.cols) { this.pendingWrap = true; this.cx = this.cols; }
  }

  private indexDown(): void {
    this.cy++;
    if (this.cy > this.bottom) { this.scrollUp(); this.cy = this.bottom; }
  }

  private scrollUp(): void {
    if (this.top === 0 && this.bottom === this.rows - 1) {
      this.scroll.push(this.rowToString(this.grid[0]));
      this.grid.shift();
      this.grid.push(this.blankRow());
    } else {
      this.grid.splice(this.top, 1);
      this.grid.splice(this.bottom, 0, this.blankRow());
    }
  }

  private reverseIndex(): void {
    this.cy--;
    if (this.cy < this.top) {
      this.cy = this.top;
      this.grid.splice(this.bottom, 1);
      this.grid.splice(this.top, 0, this.blankRow());
    }
  }

  private dispatchCsi(buf: string): void {
    const final = buf[buf.length - 1];
    const paramStr = buf.slice(0, -1).replace(/^[?<>=]/, "");
    const nums = paramStr.split(";").map((p) => (p === "" ? undefined : parseInt(p, 10)));
    const n0 = nums[0];
    switch (final) {
      case "H": case "f": this.cx = clamp((nums[1] ?? 1) - 1, 0, this.cols); this.cy = clamp((n0 ?? 1) - 1, 0, this.rows - 1); this.pendingWrap = false; break;
      case "A": this.cy = clamp(this.cy - (n0 ?? 1), this.top, this.bottom); this.pendingWrap = false; break;
      case "B": this.cy = clamp(this.cy + (n0 ?? 1), this.top, this.bottom); this.pendingWrap = false; break;
      case "C": this.cx = Math.min(this.cols, this.cx + (n0 ?? 1)); this.pendingWrap = false; break;
      case "D": this.cx = Math.max(0, this.cx - (n0 ?? 1)); this.pendingWrap = false; break;
      case "G": this.cx = clamp((n0 ?? 1) - 1, 0, this.cols); this.pendingWrap = false; break;
      case "d": this.cy = clamp((n0 ?? 1) - 1, 0, this.rows - 1); this.pendingWrap = false; break;
      case "J": this.eraseDisplay(n0 ?? 0); break;
      case "K": this.eraseLine(n0 ?? 0); break;
      case "r": this.top = clamp((nums[0] ?? 1) - 1, 0, this.rows - 1); this.bottom = clamp((nums[1] ?? this.rows) - 1, this.top, this.rows - 1); this.cx = 0; this.cy = this.top; break;
      case "s": this.save(); break;
      case "u": this.restore(); break;
      // "m" (SGR) and private ?..h/?..l (mouse, paste, alt-screen, sync) → consumed, no grid effect
      default: break;
    }
  }

  private eraseDisplay(n: number): void {
    if (n === 3) { this.scroll = []; return; }
    if (n === 2) { for (let r = 0; r < this.rows; r++) this.grid[r] = this.blankRow(); return; }
    if (n === 0) {
      for (let c = this.cx; c < this.cols; c++) this.grid[this.cy][c] = SPACE;
      for (let r = this.cy + 1; r < this.rows; r++) this.grid[r] = this.blankRow();
    } else if (n === 1) {
      for (let r = 0; r < this.cy; r++) this.grid[r] = this.blankRow();
      for (let c = 0; c <= this.cx && c < this.cols; c++) this.grid[this.cy][c] = SPACE;
    }
  }

  private eraseLine(n: number): void {
    if (n === 2) { this.grid[this.cy] = this.blankRow(); return; }
    if (n === 0) { for (let c = this.cx; c < this.cols; c++) this.grid[this.cy][c] = SPACE; }
    else if (n === 1) { for (let c = 0; c <= this.cx && c < this.cols; c++) this.grid[this.cy][c] = SPACE; }
  }

  private save(): void { this.savedCx = this.cx; this.savedCy = this.cy; }
  private restore(): void { this.cx = clamp(this.savedCx, 0, this.cols); this.cy = clamp(this.savedCy, 0, this.rows - 1); this.pendingWrap = false; }

  private rowToString(row: string[]): string {
    return row.join("").replace(/\s+$/, "");
  }

  /** The visible screen as trimmed text rows (length === rows; trailing-blank rows kept for positional asserts). */
  screenRows(): string[] {
    return this.grid.map((r) => this.rowToString(r));
  }

  /** Lines that have scrolled off the top (oldest → newest). */
  scrollbackRows(): string[] {
    return this.scroll.slice();
  }

  /** Everything ever shown (scrollback + visible screen), oldest → newest. */
  allRows(): string[] {
    return [...this.scroll, ...this.screenRows()];
  }

  /** Non-empty visible lines (scrollback + screen) — the usual target for content assertions. */
  visibleLines(): string[] {
    return this.allRows().filter((r) => r.length > 0);
  }

  /** Current cursor position (0-based). */
  cursor(): { row: number; col: number } {
    return { row: this.cy, col: Math.min(this.cx, this.cols) };
  }
}

/** Convenience: feed one or more strings into a fresh terminal and return it. */
export function renderToGrid(input: string | string[], opts: { cols?: number; rows?: number } = {}): VTerminal {
  const vt = new VTerminal(opts);
  for (const s of Array.isArray(input) ? input : [input]) vt.feed(s);
  return vt;
}

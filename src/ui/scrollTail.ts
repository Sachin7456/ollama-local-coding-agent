// scrollTail — a capped ring of the transcript text we committed to scrollback, kept as LOGICAL (unwrapped) lines.
//
// Purpose: a width-resize full reset (screenReset.ts) wipes the visible screen AND the scrollback — without a
// replay the conversation would visually vanish. So every committed chunk is recorded here, and after a reset the
// tail is re-printed; the terminal soft-wraps the logical lines at the NEW width, which is exactly the clean
// re-flow we want (re-emitting a capped transcript at the new width is the recipe capped-reflow TUIs converged on —
// THIRD_PARTY_NOTICES §5). ANSI styling is kept verbatim; the cap bounds both memory and replay cost.

import { charWidth } from "./width.ts";

export class ScrollTail {
  private chunks: string[] = [];
  private lineCount = 0;
  private readonly maxLines: number;

  constructor(maxLines = 5000) {
    this.maxLines = Math.max(1, maxLines);
  }

  /** Record a committed chunk (newline-terminated; one is added if missing). */
  record(text: string): void {
    if (!text) return;
    const flat = text.includes("\t") ? expandTabs(text) : text; // replay must re-print EXACTLY what the screen showed
    const chunk = flat.endsWith("\n") ? flat : flat + "\n";
    this.chunks.push(chunk);
    this.lineCount += countLines(chunk);
    while (this.lineCount > this.maxLines && this.chunks.length > 1) {
      this.lineCount -= countLines(this.chunks.shift() as string);
    }
  }

  /** Everything recorded (oldest → newest), ready to write verbatim after a full reset. */
  replay(): string {
    return this.chunks.join("");
  }

  /** A checkpoint (current chunk count) to `truncate` back to later — e.g. to drop a command's ephemeral output. */
  mark(): number {
    return this.chunks.length;
  }

  /** Drop chunks recorded after `mark` (clamped; a no-op if eviction has already moved past it). Lets ephemeral
   *  command output be removed from the replay ring so a reset+replay re-flows the screen without it. */
  truncate(mark: number): void {
    if (mark < 0 || mark >= this.chunks.length) return;
    while (this.chunks.length > mark) this.lineCount -= countLines(this.chunks.pop() as string);
    if (this.lineCount < 0) this.lineCount = 0;
  }

  /** Forget everything (e.g. /clear — a later reset should NOT resurrect cleared content). */
  reset(): void {
    this.chunks = [];
    this.lineCount = 0;
  }
}

function countLines(chunk: string): number {
  let n = 0;
  for (let i = 0; i < chunk.length; i++) if (chunk.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * Flatten tabs to spaces at RECORD time. Tabs expand to 8-cell stops at print time, so a replayed (reflowed) line
 * would land its tabs on different stops, and the selection width-model has no tab knowledge at all. Column
 * counting is cell-based (wide chars = 2) and skips ANSI escape sequences (best-effort terminator detection —
 * a tab inside the same line as an OSC hyperlink may still drift; both together are rare).
 */
export function expandTabs(text: string): string {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes("\t")) continue;
    let out = "";
    let col = 0;
    let inEsc = false;
    for (const ch of lines[i]) {
      if (inEsc) {
        out += ch;
        if (/[a-zA-Z~\x07\\]/.test(ch)) inEsc = false; // CSI final byte / OSC BEL-ST terminator
        continue;
      }
      if (ch === "\x1b") {
        inEsc = true;
        out += ch;
        continue;
      }
      if (ch === "\t") {
        const pad = 8 - (col % 8);
        out += " ".repeat(pad);
        col += pad;
        continue;
      }
      out += ch;
      col += charWidth(ch.codePointAt(0) ?? 0);
    }
    lines[i] = out;
  }
  return lines.join("\n");
}

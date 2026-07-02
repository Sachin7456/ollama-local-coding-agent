// viewportModel — reconstruct WHAT TEXT sits on each visible screen row, so mouse coordinates can be mapped back
// to selectable text. Inputs are the transcript tail we replay on resets (scrollTail) plus the composer frame we
// paint — i.e. content we WROTE, re-wrapped exactly the way the terminal soft-wraps it: hard cell wrap at the
// terminal width (NOT word wrap), wide characters counting 2 cells. Each row remembers whether the next row is a
// soft-wrap continuation of the same logical line (`joinsNext`) — a selection then re-joins soft-wrapped rows
// WITHOUT a newline, which is better than what most emulators' native copy does.
//
// VALIDITY: this model matches the screen ONLY right after a clean-slate replay (reset + tail + frame painted from
// the home position) — which is exactly what the controller does when a drag starts. From that state the layout is
// fully determined: content starts at the TOP; if it overflows, the terminal scrolled and the LAST rows are
// visible (bottom-anchored). Guessing the anchor of an arbitrary screen was tried and REVERTED — a wrong guess
// paints blank/wrong rows over real content.

import { charWidth, stripAnsi } from "./width.ts";

export interface ViewportRow {
  text: string; // plain text of this screen row (≤ cols display cells)
  joinsNext: boolean; // true = the next row continues the same logical line (soft wrap)
}

export interface ViewportModel {
  rows: ViewportRow[]; // exactly `rows` entries; index = 0-based screen row
  frameTop: number; // 0-based screen row where the composer frame's first row sits
}

/** Cell-exact hard wrap (what terminals do to overlong lines) — plain text in, rows of ≤ cols cells out. */
export function hardWrap(line: string, cols: number): string[] {
  if (cols <= 0) return [line];
  const out: string[] = [];
  let cur = "";
  let w = 0;
  for (const ch of line) {
    const cw = charWidth(ch.codePointAt(0) ?? 0);
    if (w + cw > cols && cur !== "") {
      out.push(cur);
      cur = "";
      w = 0;
    }
    cur += ch;
    w += cw;
  }
  out.push(cur);
  return out;
}

/** Model the screen as it looks right after a clean-slate replay of `tail` + `frame` (see VALIDITY note). */
export function buildViewportRows(tail: string, frame: string, cols: number, rows: number): ViewportModel {
  const wrapAll = (text: string): ViewportRow[] => {
    const out: ViewportRow[] = [];
    for (const logical of stripAnsi(text).split("\n")) {
      const pieces = hardWrap(logical, cols);
      for (let i = 0; i < pieces.length; i++) out.push({ text: pieces[i], joinsNext: i < pieces.length - 1 });
    }
    return out;
  };
  // the replayed tail ends with a newline (ScrollTail guarantees it), so its final split entry is the EMPTY line
  // the frame is then painted on — drop it and let the frame rows take over from there
  const tailRows = tail ? wrapAll(tail.endsWith("\n") ? tail.slice(0, -1) : tail) : [];
  const frameRows = wrapAll(frame);
  const all = tailRows.concat(frameRows);
  if (all.length >= rows) {
    // the replay overflowed the screen → the terminal scrolled → the LAST rows are what's visible
    return { rows: all.slice(all.length - rows), frameTop: rows - frameRows.length };
  }
  // shorter than the screen → content sits at the TOP (that's where a clean slate starts painting); pad BELOW
  const pad: ViewportRow[] = [];
  for (let i = all.length; i < rows; i++) pad.push({ text: "", joinsNext: false });
  return { rows: all.concat(pad), frameTop: tailRows.length };
}

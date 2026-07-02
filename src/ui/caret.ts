// caret — PURE math: where is the text cursor on screen? Given the input text, the cursor index, the prompt width and
// the terminal columns, compute the caret's (row, col) WITHIN the input block (row 0 = the prompt line), accounting
// for logical newlines, the continuation gutter on wrapped lines, and terminal wrapping. Used to place the REAL
// terminal cursor so it sits exactly where you're editing. No I/O → unit-testable.

import { stringWidth } from "./width.ts";

export function caretRowCol(text: string, cursor: number, promptWidth: number, cols: number, contWidth = 2): { row: number; col: number } {
  const safeCols = Math.max(1, cols);
  const clamped = Math.max(0, Math.min(cursor, text.length));
  const allLines = text.split("\n");
  const before = text.slice(0, clamped).split("\n");
  const lineIdx = before.length - 1; // logical line the cursor is on
  const colText = before[lineIdx]; // text on that line, before the cursor

  let row = 0;
  for (let i = 0; i < lineIdx; i++) {
    const w = (i === 0 ? promptWidth : contWidth) + stringWidth(allLines[i]);
    row += Math.max(1, Math.ceil(w / safeCols)); // display rows this full logical line occupies
  }
  const dispCol = (lineIdx === 0 ? promptWidth : contWidth) + stringWidth(colText);
  row += Math.floor(dispCol / safeCols);
  const col = dispCol % safeCols;
  return { row, col };
}

/**
 * Inverse of caretRowCol: given a screen (row, col) inside the input block, find the text index the user clicked.
 * Scans every cursor position (input is a single prompt's worth of text — short) and picks the best match: the
 * position on the target row nearest to the target col, else the position on the closest row. PURE → unit-testable.
 */
export function indexFromRowCol(
  text: string,
  targetRow: number,
  targetCol: number,
  promptWidth: number,
  cols: number,
  contWidth = 2,
): number {
  let best = 0;
  let bestScore = Infinity;
  for (let i = 0; i <= text.length; i++) {
    const { row, col } = caretRowCol(text, i, promptWidth, cols, contWidth);
    // Row mismatch dominates; among same-row candidates prefer the smallest column distance.
    const score = Math.abs(row - targetRow) * 100000 + Math.abs(col - targetCol);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

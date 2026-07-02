// mouseSelect — the PURE core of drag-selection and double-click detection (the interactive wiring lives in
// inputController). Coordinates are 0-based screen cells; text comes from viewportModel's per-row reconstruction.
// Conventions follow what terminals taught everyone: drag paints an inverse-video highlight, releasing the button
// copies the selection (we emit OSC 52 so it lands on the system clipboard, SSH included), soft-wrapped rows re-join
// without a newline, and a double-click is two presses ≤500ms and ≤1 cell apart.
//
// Column math: every character is assigned to EXACTLY ONE bucket in a single pass (partitionRow) — three separate
// overlap slices would emit a wide character twice when a span edge lands mid-glyph (2-cell shift + overflow-wrap
// of near-full rows). Zero-width codepoints (combining marks, variation selectors) advance 0 cells — same as
// hardWrap and the terminal — and travel with the character they modify.

import { charWidth } from "./width.ts";
import type { ViewportRow } from "./viewportModel.ts";

export interface Cell {
  x: number; // 0-based column
  y: number; // 0-based row
}

export interface Press extends Cell {
  at: number; // ms timestamp
}

/** Two presses close in time AND space = a double-click (the deliberate "put the caret here" gesture). */
export function isDoubleClick(prev: Press | null, next: Press, maxMs = 500): boolean {
  return Boolean(prev && next.at - prev.at <= maxMs && Math.abs(next.x - prev.x) <= 1 && Math.abs(next.y - prev.y) <= 1);
}

/** Normalize two drag endpoints into reading order (top-left first). */
export function orderSpan(a: Cell, b: Cell): { from: Cell; to: Cell } {
  const aFirst = a.y < b.y || (a.y === b.y && a.x <= b.x);
  return aFirst ? { from: a, to: b } : { from: b, to: a };
}

/** Split `line` into before/inside/after the DISPLAY-column span [fromCol, toCol] — each char lands in ONE bucket. */
export function partitionRow(line: string, fromCol: number, toCol: number): { pre: string; mid: string; post: string } {
  let pre = "";
  let mid = "";
  let post = "";
  let col = 0;
  let last: "pre" | "mid" | "post" = fromCol > 0 ? "pre" : "mid"; // where a LEADING zero-width char would belong
  for (const ch of line) {
    const cw = charWidth(ch.codePointAt(0) ?? 0);
    if (cw <= 0) {
      // zero-width (combining mark / variation selector): occupies no cell — travels with the previous char
      if (last === "pre") pre += ch;
      else if (last === "mid") mid += ch;
      else post += ch;
      continue;
    }
    if (col + cw - 1 < fromCol) {
      pre += ch;
      last = "pre";
    } else if (col <= toCol) {
      // any overlap with the span puts the WHOLE char inside (wide chars are never split — or duplicated)
      mid += ch;
      last = "mid";
    } else {
      post += ch;
      last = "post";
    }
    col += cw;
  }
  return { pre, mid, post };
}

/** Slice `line` by DISPLAY columns [fromCol, toCol] inclusive — wide characters count 2 cells and are kept whole. */
export function sliceCols(line: string, fromCol: number, toCol: number): string {
  if (toCol < fromCol) return "";
  return partitionRow(line, Math.max(0, fromCol), toCol).mid;
}

/** The selected text between two drag endpoints: soft-wrapped rows joined bare, hard line breaks kept as \n. */
export function extractSelection(rows: ViewportRow[], a: Cell, b: Cell): string {
  const { from, to } = orderSpan(a, b);
  let text = "";
  for (let y = Math.max(0, from.y); y <= to.y && y < rows.length; y++) {
    const row = rows[y];
    const fromCol = y === from.y ? from.x : 0;
    const toCol = y === to.y ? to.x : Number.MAX_SAFE_INTEGER;
    text += sliceCols(row.text, fromCol, toCol);
    if (y < to.y) text += row.joinsNext ? "" : "\n";
  }
  return text;
}

/** Repaint one row with the [fromCol, toCol] span in inverse video (an empty span still shows one highlighted cell). */
export function renderSelectedRow(line: string, fromCol: number, toCol: number): string {
  const { pre, mid, post } = partitionRow(line, Math.max(0, fromCol), toCol);
  return pre + "\x1b[7m" + (mid || " ") + "\x1b[27m" + post;
}

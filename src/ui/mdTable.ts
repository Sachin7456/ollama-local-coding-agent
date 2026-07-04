// Width-aware markdown TABLE rendering. Columns are measured as (min = widest word, max = widest line) in DISPLAY
// cells; if the natural widths fit the terminal we use them, otherwise the widest wrappable column is shrunk step by
// step until the table fits (never below a column's min), and cell text word-wraps inside its final width. This is
// the classic measure-then-shrink approach of the well-known rich-text terminal renderers. Pure → unit-testable.

import { stringWidth, truncateToWidth, wrap } from "./width.ts";
import { type Theme, makeTheme } from "./theme.ts";

export interface MdTable {
  header: string[];
  align: ("left" | "right" | "center")[];
  rows: string[][];
}

const ROW_RE = /^\s*\|(.+)\|\s*$/;
// DELIBERATE divergences from strict GFM (anti-hijack: never mistake lists/rules for tables): the separator needs
// 2+ dashes per column, and 1-column tables are rejected below (header.length < 2) — both are edge GFM shapes.
const SEP_RE = /^\s*\|\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|\s*$/;

function splitRow(line: string): string[] {
  const m = ROW_RE.exec(line);
  if (!m) return [];
  // split on UNESCAPED pipes first, THEN unescape (splitting on "|" naively would break `a\|b` cells)
  return m[1].split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/** Parse a GFM table starting at lines[start]. Returns null when it isn't one. */
export function parseMdTable(lines: string[], start: number): { table: MdTable; end: number } | null {
  if (start + 1 >= lines.length) return null;
  if (!ROW_RE.test(lines[start]) || !SEP_RE.test(lines[start + 1])) return null;
  const header = splitRow(lines[start]);
  const align = splitRow(lines[start + 1]).map((s) => {
    const left = s.startsWith(":");
    const right = s.endsWith(":");
    return left && right ? "center" : right ? "right" : "left";
  }) as MdTable["align"];
  if (header.length < 2 || align.length !== header.length) return null;
  const rows: string[][] = [];
  let end = start + 2;
  while (end < lines.length && ROW_RE.test(lines[end]) && !SEP_RE.test(lines[end])) {
    const cells = splitRow(lines[end]);
    rows.push(header.map((_h, i) => cells[i] ?? "")); // normalize ragged rows to the header width
    end++;
  }
  return { table: { header, align, rows }, end };
}

/** Column widths: start at each column's natural max, shrink the widest shrinkable column until the table fits. */
export function columnWidths(t: MdTable, cols: number): number[] {
  const n = t.header.length;
  const all = [t.header, ...t.rows];
  const maxW = new Array<number>(n).fill(1);
  const minW = new Array<number>(n).fill(1);
  for (const row of all) {
    for (let i = 0; i < n; i++) {
      maxW[i] = Math.max(maxW[i], stringWidth(row[i] ?? ""));
      // Per-word min is capped so one pathological token (a 100-char URL) can't force a 100-cell column —
      // beyond the cap the cell hard-truncates with an ellipsis instead.
      for (const word of (row[i] ?? "").split(/\s+/)) minW[i] = Math.max(minW[i], Math.min(stringWidth(word), 24));
    }
  }
  const chrome = 3 * n + 1; // "| " + " | ".. + " |"
  const budget = Math.max(n * 2, cols - chrome);
  const w = maxW.slice();
  let total = w.reduce((a, b) => a + b, 0);
  while (total > budget) {
    let widest = -1;
    for (let i = 0; i < n; i++) if (w[i] > minW[i] && (widest < 0 || w[i] > w[widest])) widest = i;
    if (widest < 0) break; // every column at its minimum — overflow, cells will truncate
    w[widest]--;
    total--;
  }
  return w;
}

function padCell(s: string, width: number, align: MdTable["align"][number]): string {
  const t = stringWidth(s) > width ? truncateToWidth(s, width) : s;
  const gap = width - stringWidth(t);
  if (align === "right") return " ".repeat(gap) + t;
  if (align === "center") return " ".repeat(Math.floor(gap / 2)) + t + " ".repeat(Math.ceil(gap / 2));
  return t + " ".repeat(gap);
}

/** Render the table with box-drawing rules, wrapped cells, and alignment. `inline` styles cell text (markdown
 *  emphasis/links) — width math stays correct because measurement strips ANSI. */
export function renderMdTable(
  t: MdTable,
  cols: number,
  theme: Theme = makeTheme(false),
  inline: (s: string) => string = (s) => s,
): string {
  const w = columnWidths(t, cols);
  const line = (l: string, m: string, r: string): string => theme.dim(l + w.map((x) => "─".repeat(x + 2)).join(m) + r);
  const renderRow = (cells: string[], style: (s: string) => string): string[] => {
    const wrapped = cells.map((c, i) => wrap(inline(c), w[i]).split("\n"));
    const height = Math.max(...wrapped.map((x) => x.length));
    const out: string[] = [];
    for (let li = 0; li < height; li++) {
      const parts = w.map((width, i) => padCell(wrapped[i][li] ?? "", width, t.align[i]));
      out.push(theme.dim("│ ") + parts.map((p) => style(p)).join(theme.dim(" │ ")) + theme.dim(" │"));
    }
    return out;
  };
  // Rounded outer corners (╭╮╰╯) to match the rest of the UI's boxes; square inner junctions.
  const out: string[] = [line("╭", "┬", "╮"), ...renderRow(t.header, theme.bold), line("├", "┼", "┤")];
  for (const row of t.rows) out.push(...renderRow(row, (s) => s));
  out.push(line("╰", "┴", "╯"));
  return out.join("\n");
}

// Colorize unified-diff text (for write/edit tool results that include a diff). Additions green, deletions red,
// hunk headers accented, file headers dimmed. If the text isn't a diff, the caller renders it normally.

import { type Theme, makeTheme } from "./theme.ts";

/** Heuristic: does this look like a unified diff (a hunk header, or several +/- lines)? */
export function looksLikeDiff(text: string): boolean {
  if (/^@@.*@@/m.test(text)) return true;
  const marks = (text.match(/^[+-]/gm) ?? []).length;
  return marks >= 2;
}

export interface DiffLine {
  tag: " " | "+" | "-" | "…"; // context / added / removed / collapsed-gap
  oldNo: number | null;
  newNo: number | null;
  text: string;
}
export interface FileDiff {
  added: number;
  removed: number;
  lines: DiffLine[];
}

/**
 * Compute a unified line diff (LCS) between old and new text, keeping `context` unchanged lines around each change
 * and collapsing the rest into "…" gaps. Returns line numbers + added/removed totals. PURE. Used by the write/edit
 * tools so their results render like `● edit_file(path)` with numbered, colorized +/- lines.
 */
export function computeLineDiff(oldText: string, newText: string, context = 3, maxLines = 300): FileDiff {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  const m = a.length;
  const n = b.length;
  const ops: DiffLine[] = [];
  if (m * n > 4_000_000) {
    // too large for O(mn) LCS → treat as a full replace (counts still accurate)
    a.forEach((t, k) => ops.push({ tag: "-", oldNo: k + 1, newNo: null, text: t }));
    b.forEach((t, k) => ops.push({ tag: "+", oldNo: null, newNo: k + 1, text: t }));
  } else {
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) ops.push({ tag: " ", oldNo: ++i, newNo: ++j, text: a[i - 1] });
      else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push({ tag: "-", oldNo: ++i, newNo: null, text: a[i - 1] });
      else ops.push({ tag: "+", oldNo: null, newNo: ++j, text: b[j - 1] });
    }
    while (i < m) ops.push({ tag: "-", oldNo: ++i, newNo: null, text: a[i - 1] });
    while (j < n) ops.push({ tag: "+", oldNo: null, newNo: ++j, text: b[j - 1] });
  }
  const added = ops.filter((o) => o.tag === "+").length;
  const removed = ops.filter((o) => o.tag === "-").length;
  // keep changed lines + `context` around them; collapse the rest to a single "…" gap
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => {
    if (o.tag !== " ") for (let x = Math.max(0, k - context); x <= Math.min(ops.length - 1, k + context); x++) keep[x] = true;
  });
  const lines: DiffLine[] = [];
  let inGap = false;
  for (let k = 0; k < ops.length; k++) {
    if (keep[k]) {
      lines.push(ops[k]);
      inGap = false;
    } else if (!inGap) {
      lines.push({ tag: "…", oldNo: null, newNo: null, text: "" });
      inGap = true;
    }
  }
  if (lines.length > maxLines) lines.splice(maxLines, lines.length, { tag: "…", oldNo: null, newNo: null, text: "" });
  return { added, removed, lines };
}

/** PLAIN (model-readable) render: `● <tool>(path)  +A -R` then numbered `<no> <tag> <text>` lines. `tool` is OUR tool name. */
export function formatFileDiff(pathLabel: string, tool: string, d: FileDiff): string {
  const head = `● ${tool}(${pathLabel})  +${d.added} -${d.removed}`;
  const width = Math.max(1, ...d.lines.map((l) => String(l.newNo ?? l.oldNo ?? "").length));
  const body = d.lines.map((l) => {
    if (l.tag === "…") return "  ⋯";
    const no = String((l.tag === "-" ? l.oldNo : l.newNo) ?? "").padStart(width);
    return `${no} ${l.tag} ${l.text}`;
  });
  return [head, ...body].join("\n");
}

/** Colorize a formatFileDiff() block for the terminal (header accent, + green, - red, context/gap dim). */
export function renderFileDiff(text: string, theme: Theme = makeTheme(false)): string {
  return text
    .split("\n")
    .map((line, idx) => {
      if (idx === 0 && line.startsWith("● ")) {
        const h = line.match(/^(● .*?\))\s+\+(\d+) -(\d+)\s*$/);
        return h ? `${theme.accent(h[1])}  ${theme.diffAdd("+" + h[2])} ${theme.diffDel("-" + h[3])}` : theme.accent(line);
      }
      const mm = line.match(/^(\s*\d*)\s([+\-])\s/);
      if (mm && mm[2] === "+") return theme.diffAdd(line);
      if (mm && mm[2] === "-") return theme.diffDel(line);
      return theme.dim(line);
    })
    .join("\n");
}

/** Count added/removed lines in a unified diff (ignoring the +++/--- file headers). */
export function diffStats(diffText: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diffText.split("\n")) {
    if (/^\+\+\+/.test(line) || /^---/.test(line)) continue; // file headers, not content
    if (/^\+/.test(line)) added += 1;
    else if (/^-/.test(line)) removed += 1;
  }
  return { added, removed };
}

/** A compact "+N -N" summary, green/red (NO_COLOR-safe via the theme). */
export function formatDiffStat(added: number, removed: number, theme: Theme = makeTheme(false)): string {
  const parts: string[] = [];
  if (added > 0) parts.push(theme.diffAdd(`+${added}`));
  if (removed > 0) parts.push(theme.diffDel(`-${removed}`));
  return parts.length > 0 ? parts.join(" ") : theme.dim("±0");
}

export function renderDiff(text: string, theme: Theme = makeTheme(false)): string {
  return text
    .split("\n")
    .map((line) => {
      if (/^@@/.test(line)) return theme.accent(line);
      if (/^(\+\+\+|---)/.test(line)) return theme.dim(line); // file headers
      if (/^\+/.test(line)) return theme.diffAdd(line);
      if (/^-/.test(line)) return theme.diffDel(line);
      return theme.dim(line);
    })
    .join("\n");
}

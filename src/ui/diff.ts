// Colorize unified-diff text (for write/edit tool results that include a diff). Additions green, deletions red,
// hunk headers accented, file headers dimmed. If the text isn't a diff, the caller renders it normally.

import { type Theme, makeTheme } from "./theme.ts";

/** Heuristic: does this look like a unified diff (a hunk header, or several +/- lines)? */
export function looksLikeDiff(text: string): boolean {
  // Require actual unified-diff STRUCTURE — a hunk header, a git banner, or a ---/+++ file-header pair. The old
  // "2+ lines starting with +/-" heuristic misfired on ordinary markdown ("- bullet" lists) and code, so reading a
  // long doc got mistaken for a diff and dumped in FULL into the transcript (flooding the chat). A real `git diff`
  // / `diff -u` always carries one of these markers; a bullet list never does.
  if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text)) return true; // a real unified hunk header
  if (/^diff --git /m.test(text)) return true; // git diff banner
  if (/^--- .+\r?\n\+\+\+ /m.test(text)) return true; // ---/+++ file-header pair
  return false;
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

/**
 * Word-level refinement bounds for a changed line pair: the shared prefix length and the shared suffix length
 * (never overlapping the prefix). The middle is what actually changed. The classic cheap-and-safe technique used
 * by git's diff-highlight — no token diff, so it never fragments. Pure → testable.
 */
export function commonEnds(a: string, b: string): { pre: number; suf: number } {
  const max = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < max && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  return { pre, suf };
}

/** Style one paired line's content: shared ends in the base color, the changed middle in reverse-video. */
function emphasizeMid(content: string, pre: number, suf: number, base: (s: string) => string, theme: Theme): string {
  const mid = content.slice(pre, content.length - suf);
  if (!mid || (pre === 0 && suf === 0)) return base(content); // whole line differs → no highlight (diff-highlight rule)
  return base(content.slice(0, pre)) + theme.inverse(base(mid)) + base(content.slice(content.length - suf));
}

const DIFF_LINE_RE = /^(\s*\d*\s)([+\-])(\s)(.*)$/;

/** Colorize a formatFileDiff() block: header accent, + green, - red, context dim, and WORD-LEVEL reverse-video
 *  highlights when a run of removed lines is followed by an equal run of added lines (paired by position). */
export function renderFileDiff(text: string, theme: Theme = makeTheme(false)): string {
  const lines = text.split("\n");
  // Pair equal-count -/+ runs by position → per-line {pre,suf} refinement bounds.
  const bounds = new Map<number, { pre: number; suf: number }>();
  for (let i = 1; i < lines.length; i++) {
    const del: number[] = [];
    while (i < lines.length && DIFF_LINE_RE.exec(lines[i])?.[2] === "-") del.push(i++);
    if (del.length === 0) continue;
    const add: number[] = [];
    let j = i;
    while (j < lines.length && DIFF_LINE_RE.exec(lines[j])?.[2] === "+") add.push(j++);
    if (add.length === del.length) {
      for (let k = 0; k < del.length; k++) {
        const a = DIFF_LINE_RE.exec(lines[del[k]])![4];
        const b = DIFF_LINE_RE.exec(lines[add[k]])![4];
        const e = commonEnds(a, b);
        bounds.set(del[k], e);
        bounds.set(add[k], e);
      }
    }
    i = j - 1;
  }
  return lines
    .map((line, idx) => {
      if (idx === 0 && line.startsWith("● ")) {
        const h = line.match(/^(● .*?\))\s+\+(\d+) -(\d+)\s*$/);
        return h ? `${theme.accent(h[1])}  ${theme.diffAdd("+" + h[2])} ${theme.diffDel("-" + h[3])}` : theme.accent(line);
      }
      const mm = DIFF_LINE_RE.exec(line);
      if (mm && (mm[2] === "+" || mm[2] === "-")) {
        const base = mm[2] === "+" ? theme.diffAdd : theme.diffDel;
        const e = bounds.get(idx);
        if (e && theme.enabled) return base(mm[1] + mm[2] + mm[3]) + emphasizeMid(mm[4], e.pre, e.suf, base, theme);
        return base(line);
      }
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

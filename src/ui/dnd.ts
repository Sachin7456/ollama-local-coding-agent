// Drag-and-drop file paths. When you drag a file onto a terminal, it "types" the path for you — but wrapped in
// quotes and/or with spaces backslash-escaped (POSIX convention), often several at once. This turns that raw insert
// into clean, usable path(s). PURE → unit-testable. Windows backslash path separators are preserved (only "\ "
// escaped-space sequences are unescaped, which is the drag-drop convention, not general backslash handling).

// A path start: ~/  ./  ../  /abs  X:\ or X:/ (Windows drive)  \\ (UNC).
const PATH_START = /^(~\/|\.\.?[\\/]|[\\/]|[A-Za-z]:[\\/]|\\\\)/;

/** Split a dropped blob into tokens, honoring quotes and backslash-escaped spaces. */
export function splitDropTokens(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  const flush = (): void => {
    if (started) {
      out.push(cur);
      cur = "";
      started = false;
    }
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === "\\" && text[i + 1] === " ") {
      cur += " ";
      started = true;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      flush();
      continue;
    }
    cur += ch;
    started = true;
  }
  flush();
  return out.filter((t) => t.length > 0);
}

/** Does this token look like a filesystem path (absolute, home, relative, Windows drive or UNC)? */
export function looksLikePath(s: string): boolean {
  const t = s.trim().replace(/^['"]/, "").replace(/['"]$/, "");
  return t.length > 0 && PATH_START.test(t);
}

/** Extract clean path(s) from a dropped/pasted blob (unquoted, spaces un-escaped, drive letter uppercased —
 *  a lowercase `c:` confuses both readers and small models). Empty when it isn't a drop. */
export function normalizeDroppedPaths(text: string): string[] {
  return splitDropTokens(text)
    .filter(looksLikePath)
    .map((t) => t.replace(/^([a-z]):/, (_m, d: string) => d.toUpperCase() + ":"));
}

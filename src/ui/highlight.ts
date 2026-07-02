// Lightweight, language-aware syntax highlighting for fenced code blocks. A single-pass, per-line scanner (no
// external grammar, zero-dep) that colors the four token classes that carry most of the visual signal: comments,
// strings, numbers, and language keywords. It is deliberately PRAGMATIC — it does not build a full parse tree
// (over-building the renderer is a known trap); block comments / template strings that span lines are colored only
// on the line they open. Every colored slice is a verbatim substring of the input, so with a disabled theme (or an
// unknown language) the output is byte-identical to the input.

import { type Theme, makeTheme } from "./theme.ts";

export interface LangSpec {
  keywords: Set<string>;
  /** Line-comment marker (rest of the line after it is a comment), if the language has one. */
  lineComment?: string;
}

const kw = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean));

const CURLY_KW = kw(`
  const let var function return if else for while do switch case break continue class extends new this super
  import from export default async await try catch finally throw typeof instanceof in of yield void delete
  null undefined true false interface type enum implements public private protected readonly static get set as
  satisfies namespace declare abstract keyof infer is
`);

const PY_KW = kw(`
  def return if elif else for while import from as class try except finally raise with lambda yield global
  nonlocal pass break continue None True False and or not in is async await assert del elif print self
`);

const SH_KW = kw(`
  if then else elif fi for while until do done case esac function return export local readonly declare
  echo cd set unset source true false test in
`);

// Language aliases → the ONE spec that drives the scanner. Unknown languages fall through to `null` (no-op).
const SPECS: Record<string, LangSpec> = {
  js: { keywords: CURLY_KW, lineComment: "//" },
  javascript: { keywords: CURLY_KW, lineComment: "//" },
  jsx: { keywords: CURLY_KW, lineComment: "//" },
  ts: { keywords: CURLY_KW, lineComment: "//" },
  typescript: { keywords: CURLY_KW, lineComment: "//" },
  tsx: { keywords: CURLY_KW, lineComment: "//" },
  java: { keywords: CURLY_KW, lineComment: "//" },
  c: { keywords: CURLY_KW, lineComment: "//" },
  cpp: { keywords: CURLY_KW, lineComment: "//" },
  go: { keywords: CURLY_KW, lineComment: "//" },
  rust: { keywords: CURLY_KW, lineComment: "//" },
  py: { keywords: PY_KW, lineComment: "#" },
  python: { keywords: PY_KW, lineComment: "#" },
  sh: { keywords: SH_KW, lineComment: "#" },
  bash: { keywords: SH_KW, lineComment: "#" },
  shell: { keywords: SH_KW, lineComment: "#" },
  zsh: { keywords: SH_KW, lineComment: "#" },
  json: { keywords: kw("true false null") },
};

/** Resolve a fence language tag (e.g. "```ts") to a scanner spec, or null when unknown/absent. */
export function langSpec(lang: string): LangSpec | null {
  return SPECS[lang.trim().toLowerCase()] ?? null;
}

const isWordStart = (ch: string): boolean => /[A-Za-z_$]/.test(ch);
const isWord = (ch: string): boolean => /[A-Za-z0-9_$]/.test(ch);
const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";

/** Color ONE line of code. Every appended slice is verbatim, so stripped output equals the input line. */
export function highlightLine(line: string, spec: LangSpec, theme: Theme): string {
  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (spec.lineComment && line.startsWith(spec.lineComment, i)) {
      out += theme.dim(line.slice(i)); // rest of the line is a comment
      break;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\") {
          j += 2; // skip an escaped char
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      out += theme.ok(line.slice(i, j));
      i = j;
      continue;
    }
    if (isDigit(ch) && (i === 0 || !isWord(line[i - 1]))) {
      let j = i;
      while (j < n && /[0-9a-fA-FxX._]/.test(line[j])) j++;
      out += theme.warn(line.slice(i, j));
      i = j;
      continue;
    }
    if (isWordStart(ch)) {
      let j = i;
      while (j < n && isWord(line[j])) j++;
      const word = line.slice(i, j);
      out += spec.keywords.has(word) ? theme.accent(word) : word;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Highlight a (possibly multi-line) code block for `lang`. Returns the input unchanged when the theme is disabled
 * or the language is unknown — callers can then apply their own plain fallback (e.g. a single code color).
 */
export function highlightCode(code: string, lang: string, theme: Theme = makeTheme(false)): string {
  const spec = langSpec(lang);
  if (!spec || !theme.enabled) return code;
  return code
    .split("\n")
    .map((line) => highlightLine(line, spec, theme))
    .join("\n");
}

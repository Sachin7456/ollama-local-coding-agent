// Fuzzy matching with fzf-style scoring (the ranking users know from fzf/nucleo): a pattern matches when its chars
// appear IN ORDER in the text; the score prefers matches at word boundaries, camelCase humps and consecutive runs,
// and penalizes gaps. Classic dynamic programming over two reused rows (no full matrix). Pure → unit-testable.
// Technique documented in the fzf algorithm write-ups (see THIRD_PARTY_NOTICES §5).

const SCORE_MATCH = 16;
const GAP_START = -3;
const GAP_EXTEND = -1;
const BONUS_BOUNDARY = 8; // after a non-word char
const BONUS_DELIMITER = 9; // after / , : ; |
const BONUS_WHITE = 10; // after whitespace (start of a word)
const BONUS_CAMEL = 7; // lower→Upper or letter→digit transition
const BONUS_CONSECUTIVE = 4;
const BONUS_FIRST_CHAR_MULT = 2;

const enumClass = { white: 0, nonWord: 1, delimiter: 2, lower: 3, upper: 4, digit: 5 } as const;
type CharClass = (typeof enumClass)[keyof typeof enumClass];

function classOf(ch: string): CharClass {
  if (/\s/.test(ch)) return enumClass.white;
  if ("/,:;|".includes(ch)) return enumClass.delimiter;
  if (ch >= "a" && ch <= "z") return enumClass.lower;
  if (ch >= "A" && ch <= "Z") return enumClass.upper;
  if (ch >= "0" && ch <= "9") return enumClass.digit;
  return enumClass.nonWord;
}

/** Position bonus from the (previous, current) char-class transition — the heart of fzf-style ranking. */
function bonusFor(prev: CharClass, cur: CharClass): number {
  if (cur === enumClass.nonWord || cur === enumClass.delimiter || cur === enumClass.white) return 0;
  if (prev === enumClass.white) return BONUS_WHITE;
  if (prev === enumClass.delimiter) return BONUS_DELIMITER;
  if (prev === enumClass.nonWord) return BONUS_BOUNDARY;
  if (prev === enumClass.lower && cur === enumClass.upper) return BONUS_CAMEL;
  if (prev !== enumClass.digit && cur === enumClass.digit) return BONUS_CAMEL;
  return 0;
}

/**
 * Score `pattern` against `text` (case-insensitive; pattern chars must appear in order).
 * Returns null when the pattern is not a subsequence; higher scores are better matches.
 */
export function fuzzyScore(pattern: string, text: string): number | null {
  const p = pattern.toLowerCase();
  const t = text.toLowerCase();
  const m = p.length;
  const n = t.length;
  if (m === 0) return 0;
  if (m > n) return null;

  // Fast reject + per-position bonus precompute.
  let pi = 0;
  for (let i = 0; i < n && pi < m; i++) if (t[i] === p[pi]) pi++;
  if (pi < m) return null;
  const bonus = new Array<number>(n);
  let prev: CharClass = enumClass.white;
  for (let i = 0; i < n; i++) {
    const c = classOf(text[i]);
    bonus[i] = bonusFor(prev, c);
    prev = c;
  }

  // Two-row DP. end[j] = best score with p[0..i] whose LAST matched char sits exactly at text position j.
  // A match at j extends either the previous row's match at j-1 (a consecutive run → bonus) or an earlier
  // previous-row match with a gap (decayed: GAP_START to open + GAP_EXTEND per extra skipped cell).
  const NEG = -Infinity;
  let end = new Array<number>(n).fill(NEG);
  for (let i = 0; i < m; i++) {
    const nextEnd = new Array<number>(n).fill(NEG);
    let decayed = NEG; // best gap-penalized end[k] for k ≤ j-2, maintained as j advances
    for (let j = i; j < n; j++) {
      const endPrev = j > 0 ? end[j - 1] : NEG;
      if (t[j] === p[i]) {
        const base =
          i === 0 ? 0 : Math.max(endPrev !== NEG ? endPrev + BONUS_CONSECUTIVE : NEG, decayed);
        if (base !== NEG) {
          const mult = i === 0 ? BONUS_FIRST_CHAR_MULT : 1;
          nextEnd[j] = base + SCORE_MATCH + bonus[j] * mult;
        }
      }
      // For the NEXT j, end[j-1] becomes a gap-start candidate; older candidates decay one more cell.
      decayed = Math.max(decayed === NEG ? NEG : decayed + GAP_EXTEND, endPrev === NEG ? NEG : endPrev + GAP_START);
    }
    end = nextEnd;
  }
  let score = NEG;
  for (const v of end) if (v > score) score = v; // loop, not spread — a spread overflows the stack on huge labels
  return score === NEG ? null : score;
}

export interface Scored<T> {
  item: T;
  score: number;
}

/** Filter+rank items by fuzzy score (stable: ties keep the original order). */
export function fuzzyRank<T>(pattern: string, items: T[], key: (it: T) => string): T[] {
  if (!pattern.trim()) return items;
  const scored: { item: T; score: number; idx: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const s = fuzzyScore(pattern, key(items[i]));
    if (s !== null) scored.push({ item: items[i], score: s, idx: i });
  }
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.item);
}

// autosuggest — PURE inline "ghost text" suggestion (SRP: pick the suffix; rendering lives in the controller). As you
// type, offer a history entry that extends what you've typed (fish/zsh strategy), falling back to a slash-command
// completion. Returns just the untyped SUFFIX (may be ""), which the controller draws dimmed after the caret and
// Right/End accepts. No I/O → unit-testable.
//
// Relevance: when a `context` (the current conversation's recent text) is supplied, prefix matches are RANKED by
// word-overlap with that context — so the suggestion relates to what you're working on now, not a random old prompt
// from an unrelated chat. With no context it degrades to the plain "most-recent match" behavior.

function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((t) => !STOP.has(t));
}
const STOP = new Set(["the", "and", "for", "you", "this", "that", "with", "your", "have", "can", "please", "add", "make", "create"]);

export function suggest(prefix: string, history: string[], commandNames: string[] = [], context = ""): string {
  if (!prefix) return "";
  const ctx = context ? new Set(tokenize(context)) : null;
  let best = "";
  let bestScore = -Infinity;
  // scan newest→oldest; score = relevance(2×) + recency, so with no context the newest match wins (old behavior)
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.length <= prefix.length || !h.startsWith(prefix)) continue;
    const recency = history.length > 1 ? i / (history.length - 1) : 1;
    let overlap = 0;
    if (ctx && ctx.size) {
      const toks = tokenize(h.slice(prefix.length)); // relevance of the SUGGESTED part, not what you already typed
      if (toks.length) {
        let m = 0;
        for (const t of toks) if (ctx.has(t)) m++;
        overlap = m / toks.length;
      }
    }
    const score = overlap * 2 + recency;
    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }
  if (best) return best.slice(prefix.length);
  // slash-command completion: "/mo" → "de" (for /mode)
  if (prefix.startsWith("/") && !prefix.includes(" ")) {
    const q = prefix.slice(1).toLowerCase();
    if (q) {
      for (const name of commandNames) {
        if (name.length > q.length && name.toLowerCase().startsWith(q)) return name.slice(q.length);
      }
    }
  }
  return "";
}

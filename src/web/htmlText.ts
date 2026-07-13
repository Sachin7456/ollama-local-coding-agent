// Zero-dep HTML → readable text for the web tools. A full Readability extractor needs a DOM tree (a dependency) — this
// is the pragmatic "good enough" boilerplate stripper (a full DOM library is a dependency). CRITICAL: it PRESERVES links — the
// URL-origin tier-3 set is built from the hrefs this extracts, so "strip all tags" (which drops <a href>) would
// leave that set empty and break follow-that-link while the byte-drip attack (visible URLs) is unaffected.

const ENTITIES: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&nbsp;": " ",
  "&mdash;": "—", "&ndash;": "–", "&hellip;": "…", "&copy;": "©", "&reg;": "®",
};

/** Decode the common named entities + numeric (&#NN; / &#xHH;) references in ONE left-to-right pass (a two-pass decode
 * would double-decode `&amp;#38;lt;` → `&lt;`; single-pass leaves it the literal `&lt;` it must stay). Zero-dep. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, g: string) => {
    if (g[0] === "#") {
      const n = g[1] === "x" || g[1] === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      return safeCodePoint(n);
    }
    return ENTITIES["&" + g.toLowerCase() + ";"] ?? m;
  });
}
// Decode a numeric reference to a character, but REFUSE C0/C1 controls (an entity-encoded ESC → terminal ANSI/OSC
// injection when the result renders; NUL/backspace into model context) and lone surrogates (ill-formed strings the model
// API rejects). Keep TAB/LF. Mirrors safety.ts isDangerousControlCp.
function safeCodePoint(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return "";
  if ((n < 0x20 && n !== 0x09 && n !== 0x0a) || n === 0x7f || (n >= 0x80 && n <= 0x9f) || (n >= 0xd800 && n <= 0xdfff)) return "";
  try {
    return String.fromCodePoint(n);
  } catch {
    return "";
  }
}

/** Absolute-URL resolution against the page base (respects a <base href>); returns null for non-http(s)/unresolvable. */
function resolveHref(href: string, base: string): string | null {
  try {
    const u = new URL(href, base); // Node URL = RFC-3986 relative/./.. resolution
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const BLOCK_TAGS = /<\/?(p|div|section|article|main|h[1-6]|li|tr|br|hr|blockquote|pre|table)\b[^>]*>/gi;

// Whole non-content subtrees removed before text extraction. Done with a LINEAR indexOf scan, NOT a
// `<tag>[\s\S]*?</tag>` regex: that regex is O(n²) on hostile input (every unclosed opener backtracks to end-of-input),
// so one page of `<script >` repeats at the 5 MB cap blocks the event loop for tens of minutes. The scan drops each
// block to its first matching close, or to end-of-input if unclosed (so raw JS/CSS never leaks either).
const MAX_HTML = 6_000_000; // parser-input ceiling (the decoded-byte fetch cap is 5 MB; this bounds direct callers too)
const DROP_TAGS = ["script", "style", "noscript", "template", "svg", "nav", "header", "footer", "aside", "form"];
function stripDropBlocks(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    let matched = "";
    for (const tag of DROP_TAGS) {
      if (lower.startsWith("<" + tag, lt)) {
        const after = lower.charCodeAt(lt + 1 + tag.length); // boundary: whitespace, '>' or '/' (else e.g. <formx>)
        if (Number.isNaN(after) || after === 0x20 || after === 0x09 || after === 0x0a || after === 0x0d || after === 0x3e || after === 0x2f) {
          matched = tag;
          break;
        }
      }
    }
    if (!matched) {
      out += "<";
      i = lt + 1;
      continue;
    }
    const close = lower.indexOf("</" + matched, lt);
    if (close === -1) break; // unclosed drop-block → discard the rest
    const closeEnd = html.indexOf(">", close);
    out += " ";
    i = closeEnd === -1 ? html.length : closeEnd + 1;
  }
  return out;
}

export interface HtmlText {
  text: string;
  links: string[]; // absolute http(s) hrefs found on the page (the tier-3 origin set), deduped + capped
}

/**
 * Convert HTML to readable text, PRESERVING anchors as `text (absURL)` and returning the extracted absolute links.
 * `baseUrl` is the fetched URL (a <base href> overrides it). `maxChars` truncates with a marker; `maxLinks` caps the
 * link alphabet an attacker menu can offer.
 */
export function htmlToText(html: string, baseUrl: string, opts: { maxChars?: number; maxLinks?: number } = {}): HtmlText {
  const maxChars = opts.maxChars ?? 100_000;
  const maxLinks = opts.maxLinks ?? 100;
  if (html.length > MAX_HTML) html = html.slice(0, MAX_HTML); // bound the parser input (CPU guard, defense-in-depth)

  // A <base href> overrides the page base for relative-URL resolution.
  const baseTag = html.match(/<base\b[^>]*\bhref\s*=\s*["']?([^"'>\s]+)/i);
  let base = baseUrl;
  if (baseTag) {
    try {
      base = new URL(baseTag[1], baseUrl).href;
    } catch {
      /* keep baseUrl */
    }
  }

  // Main-content bias: prefer <main>; fall back to <article> ONLY if it's a substantial fraction of the doc — a lazy
  // "first <article>" grab returns one teaser on a listing page (many small <article> cards) and lets a hostile page
  // blank itself with an early empty <article></article>. Else the whole doc.
  let body = html;
  const mainM = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainM) {
    body = mainM[1];
  } else {
    const artM = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
    if (artM && artM[1].length > html.length * 0.4) body = artM[1];
  }

  body = body.replace(/<!--[\s\S]*?-->/g, ""); // comments
  body = stripDropBlocks(body); //                boilerplate subtrees (linear scan — see stripDropBlocks)

  // Substitute anchors → `text (absURL)`, collecting the resolved links (capped, deduped). The `\shref` (whitespace
  // before href) avoids matching `data-href`; the inner-text quantifier is BOUNDED (real anchor text is short) so an
  // `<a>`-spam page without closes can't drive the lazy match O(n²).
  const links: string[] = [];
  const seen = new Set<string>();
  body = body.replace(
    /<a\b[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+))[^>]*>([\s\S]{0,4000}?)<\/a>/gi,
    (_m, dq, sq, uq, inner) => {
      const abs = resolveHref((dq ?? sq ?? uq ?? "").trim(), base);
      const label = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!abs) return label; // non-http(s)/unresolvable → keep just the text
      if (!seen.has(abs) && links.length < maxLinks) {
        seen.add(abs);
        links.push(abs);
      }
      return label ? `${label} (${abs})` : `(${abs})`;
    },
  );

  body = body.replace(BLOCK_TAGS, "\n"); // block boundaries → newlines
  body = body.replace(/<[^>]+>/g, ""); //  strip all remaining tags
  body = decodeEntities(body);
  body = body.replace(/[ \t\f\v]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  let text = body;
  if (text.length > maxChars) {
    let cut = maxChars;
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // don't split a surrogate pair (would leave a lone surrogate)
    text = text.slice(0, cut) + `\n… (truncated at ${maxChars} chars)`;
  }
  return { text, links };
}

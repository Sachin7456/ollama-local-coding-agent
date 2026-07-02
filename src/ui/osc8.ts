// OSC-8 terminal hyperlinks: wrap visible text in an anchor pointing at a URL, the terminal equivalent of an <a>.
// Format: ESC ] 8 ; ; URL ST  <text>  ESC ] 8 ; ; ST   (ST = ESC \). Terminals that understand it make the text
// clickable; the visible text is unchanged either way. We keep it OFF unless explicitly enabled, and only linkify
// short markdown-style links (the visible text is brief, so it never fights the width-aware wrapper).
//
// Width note: these sequences are OSC (not CSI), so stripAnsi in width.ts is extended to drop them → the visible
// width stays correct.

const OSC = "\x1b]8;;";
const ST = "\x1b\\";

/** Wrap `text` as a clickable link to `url`. When disabled (or no url) returns the text untouched. */
export function hyperlink(text: string, url: string, enabled = true): string {
  if (!enabled || !url) return text;
  return `${OSC}${url}${ST}${text}${OSC}${ST}`;
}

// A markdown inline link: [visible text](https://url). URL is taken verbatim up to the closing paren.
const MD_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** Turn markdown `[text](url)` links into OSC-8 hyperlinks. No-op when disabled. */
export function linkifyMarkdown(s: string, enabled = true): string {
  if (!enabled) return s;
  return s.replace(MD_LINK_RE, (_m, text: string, url: string) => hyperlink(text, url, true));
}

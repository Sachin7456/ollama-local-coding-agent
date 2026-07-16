// Pragmatic Markdown → ANSI for assistant answers. A coding agent needs a SUBSET (headings, emphasis, inline +
// fenced code with language-aware highlighting, lists, blockquotes, clickable links, width-aware TABLES) — NOT
// images/LaTeX (over-building the renderer is a known trap). Width-aware via wrap(). When the theme is disabled,
// markers are simply stripped (cleaner plain text).

import { type Theme, makeTheme } from "./theme.ts";
import { wrap, stringWidth } from "./width.ts";
import { highlightLine, langSpec } from "./highlight.ts";
import { linkifyMarkdown } from "./osc8.ts";
import { parseMdTable, renderMdTable } from "./mdTable.ts";
import { isErDiagram, parseErDiagram, renderErDiagram } from "./erDiagram.ts";

/** Fence languages we render as a diagram (Mermaid `erDiagram`, or an `er`/`erd` shorthand). */
function isDiagramLang(lang: string): boolean {
  return /^(mermaid|er|erd)$/i.test(lang.trim());
}

/** Apply inline styles: links, `code`, **bold**, *italic*. Order matters (links + code first, bold before italic). */
export function renderInline(s: string, theme: Theme = makeTheme(false), links = false): string {
  let out = linkifyMarkdown(s, links); // capture [text](url) verbatim before other markers touch it
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => theme.code(code));
  out = out.replace(/\*\*([^*]+)\*\*/g, (_m, b: string) => theme.bold(b));
  out = out.replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, (_m, pre: string, it: string) => pre + theme.italic(it));
  return out;
}

export function renderMarkdown(md: string, theme: Theme = makeTheme(false), cols = 80): string {
  const out: string[] = [];
  const links = theme.enabled; // OSC-8 hyperlinks only when the terminal is styled (a safe capability proxy)
  let inFence = false;
  let fenceLang = "";
  let diagramBuf: string[] = []; // buffers a diagram fence's body until it closes
  const src = md.split(/\r\n|\r|\n/); // tolerate CRLF / lone CR — a retained \r would break every block regex (`$`)
  for (let li = 0; li < src.length; li++) {
    const line = src[li];
    if (!inFence) {
      const tbl = parseMdTable(src, li);
      if (tbl) {
        out.push(renderMdTable(tbl.table, cols, theme, (s) => renderInline(s, theme, links)));
        li = tbl.end - 1; // consumed through the table's last row
        continue;
      }
    }
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      if (inFence) {
        // closing fence: if it was a diagram fence, render the buffered body as an ER diagram
        if (isDiagramLang(fenceLang) && isErDiagram(diagramBuf.join("\n"))) {
          out.push(renderErDiagram(parseErDiagram(diagramBuf.join("\n")), cols, theme));
        }
        inFence = false;
        fenceLang = "";
        diagramBuf = [];
      } else {
        inFence = true;
        fenceLang = fence[1].trim(); // remember the language for highlighting; the marker line itself is dropped
        diagramBuf = [];
      }
      continue;
    }
    if (inFence) {
      if (isDiagramLang(fenceLang)) {
        diagramBuf.push(line); // buffer the diagram body; render it whole when the fence closes
        continue;
      }
      const spec = theme.enabled ? langSpec(fenceLang) : null;
      out.push(spec ? highlightLine(line, spec, theme) : theme.code(line));
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const text = renderInline(h[2], theme, links);
      out.push(theme.accent(text));
      // top levels (#/##/###) get a dim underline rule so sections read as structured; deeper levels stay plain so a
      // heading-heavy answer doesn't turn into a wall of rules. Rule width = the heading's display width, clamped.
      if (h[1].length <= 3) out.push(theme.dim("─".repeat(Math.max(1, Math.min(stringWidth(text), cols)))));
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      out.push(theme.dim("│ ") + renderInline(q[1], theme, links));
      continue;
    }
    const b = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (b) {
      const depth = Math.floor(b[1].replace(/\t/g, "  ").length / 2); // ~2 spaces (or a tab) per nesting level → a tiered glyph
      const glyph = depth <= 0 ? "•" : depth === 1 ? "◦" : "–";
      out.push(`${b[1]}${theme.accent(glyph)} ${renderInline(b[2], theme, links)}`);
      continue;
    }
    const n = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
    if (n) {
      out.push(`${n[1]}${theme.accent(n[2] + ".")} ${renderInline(n[3], theme, links)}`);
      continue;
    }
    if (line.trim() === "") {
      out.push("");
      continue;
    }
    out.push(wrap(renderInline(line, theme, links), cols));
  }
  return out.join("\n");
}

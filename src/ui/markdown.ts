// Pragmatic Markdown → ANSI for assistant answers. A coding agent needs a SUBSET (headings, emphasis, inline +
// fenced code with language-aware highlighting, lists, blockquotes, clickable links, width-aware TABLES) — NOT
// images/LaTeX (over-building the renderer is a known trap). Width-aware via wrap(). When the theme is disabled,
// markers are simply stripped (cleaner plain text).

import { type Theme, makeTheme } from "./theme.ts";
import { wrap } from "./width.ts";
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
  const src = md.split("\n");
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
      out.push(theme.accent(renderInline(h[2], theme, links)));
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      out.push(theme.dim("│ ") + renderInline(q[1], theme, links));
      continue;
    }
    const b = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (b) {
      out.push(`${b[1]}${theme.accent("•")} ${renderInline(b[2], theme, links)}`);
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

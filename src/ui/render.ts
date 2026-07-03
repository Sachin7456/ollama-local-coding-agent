// One renderer for the agent's event stream — replaces the three near-duplicate printers in main.ts. PURE: it
// returns the string to print ("" = print nothing), so it's unit-testable and the I/O stays in main.ts.
// A `scope` prefixes worker lines (multi-agent); `streaming` means assistant TEXT was already written live via
// onToken, so we don't re-print it; `markdown` renders assistant answers through the markdown subset.

import type { AgentEvent } from "../agent/agent.ts";
import { type Theme, makeTheme } from "./theme.ts";
import { truncateToWidth } from "./width.ts";
import { renderMarkdown } from "./markdown.ts";
import { looksLikeDiff, renderDiff, diffStats, formatDiffStat, renderFileDiff } from "./diff.ts";
import { formatContextMeter } from "./meter.ts";

export interface RenderCtx {
  theme: Theme;
  cols: number;
  scope?: string;
  streaming?: boolean;
  markdown?: boolean;
  threshold?: number;
}

/** One JSON object per agent event (for `--output-format json` / scripts / piping). PURE. */
/**
 * One-line preview of a tool call's arguments. Long string values (a write_file body, a big edit) collapse to a
 * short head plus a dim-able "… (+N lines)" — the CALL line should say WHAT is happening, the result's diff block
 * already shows the change itself. Display-only: the tool receives the full arguments untouched.
 */
export function previewArgs(args: unknown): string {
  if (!args || typeof args !== "object") return JSON.stringify(args ?? {});
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === "string" && v.length > 96) {
      const lines = v.split("\n").length;
      const head = JSON.stringify(v.slice(0, 48)); // JSON-escape the head so newlines/quotes stay one-line-safe
      parts.push(`"${k}":${head.slice(0, -1)}…" (+${lines > 1 ? `${lines} lines` : `${v.length} chars`})`);
    } else {
      parts.push(`"${k}":${JSON.stringify(v)}`);
    }
  }
  const s = `{${parts.join(",")}}`;
  return s.length > 240 ? s.slice(0, 240) + "…}" : s;
}

export function renderEventJson(e: AgentEvent): string {
  return JSON.stringify(e);
}

export function renderEvent(e: AgentEvent, ctx: RenderCtx): string {
  const t = ctx.theme ?? makeTheme(false);
  const prefix = ctx.scope && ctx.scope !== "orchestrator" ? `[${ctx.scope}] ` : "";
  const pfx = (s: string): string => (prefix ? s.split("\n").map((l) => prefix + l).join("\n") : s);

  if (e.type === "assistant") {
    if (e.toolCalls.length > 0) {
      // leading blank: every step block breathes (results carry a trailing blank too — generous, readable air)
      return pfx("\n" + e.toolCalls.map((c) => t.tool(`  → ${c.function.name}(${previewArgs(c.function.arguments)})`)).join("\n"));
    }
    if (ctx.streaming) return ""; // text already streamed live
    const text = e.text.trim();
    if (!text) return "";
    return pfx("\n" + (ctx.markdown ? renderMarkdown(text, t, ctx.cols) : t.assistant(text)));
  }
  if (e.type === "tool_result") {
    // a task checklist → show it multi-line, colored by glyph (✓ done / ▶ current / ☐ pending)
    if (e.tool === "todo_write" && !e.content.startsWith("Error")) {
      return pfx(
        e.content
          .split("\n")
          .map((l) => (l.includes("✓") ? t.ok(l) : l.includes("▶") ? t.accent(l) : t.dim(l)))
          .join("\n"),
      );
    }
    // a `● <tool>(path)  +A -R` block from write/edit/multi_edit → numbered, colorized file diff, COLLAPSED for a
    // clean transcript: header + the first few lines + a dim "… +N lines" (the model still gets the full detail —
    // this trim is display-only). Click-to-expand needs the fullscreen viewport (future work).
    const gi = e.content.startsWith("● ") ? 0 : e.content.indexOf("\n● ");
    if (gi >= 0) {
      // the diff header (● tool(path) +N -N) already says everything — the "Wrote N bytes" pre-summary is noise
      const pre = "";
      const rendered = renderFileDiff(e.content.slice(gi === 0 ? 0 : gi + 1), t).split("\n");
      const SHOW = 7; // header + 6 diff lines
      const body =
        rendered.length > SHOW + 1
          ? [...rendered.slice(0, SHOW), t.dim(`  … +${rendered.length - SHOW} lines`)].join("\n")
          : rendered.join("\n");
      return pre + body + "\n"; // trailing blank: each step gets breathing room in the transcript
    }
    if (looksLikeDiff(e.content)) {
      const { added, removed } = diffStats(e.content); // a +N -N summary above a raw unified diff (e.g. `git diff`)
      return pfx(t.dim(`  ↳ ${e.tool} `) + formatDiffStat(added, removed, t) + "\n" + renderDiff(e.content, t)) + "\n";
    }
    const oneLine = e.content.replace(/\s+/g, " ");
    const room = Math.max(20, ctx.cols - 24);
    return pfx(t.toolResult(`  ↳ [${e.decision}] ${e.tool}: ${truncateToWidth(oneLine, room)}`)) + "\n";
  }
  if (e.type === "compaction") {
    const trimmed = e.truncatedChars ? `, trimmed ${e.truncatedChars} chars` : "";
    return pfx(t.dim(`  · compacted context (summarized ${e.summarized} msgs${trimmed}) to fit the window`));
  }
  if (e.type === "warning") {
    return pfx("\n" + t.warn(`⚠️  ${e.message}`));
  }
  if (e.type === "context") {
    const m = formatContextMeter(e.usedTokens, e.numCtx, ctx.threshold ?? 0.75, t);
    return m.warn ? pfx(`  ${m.line}`) : ""; // only surface as the window fills (quiet otherwise)
  }
  return ""; // done / reflection: handled elsewhere
}

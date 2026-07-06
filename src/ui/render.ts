// One renderer for the agent's event stream — replaces the three near-duplicate printers in main.ts. PURE: it
// returns the string to print ("" = print nothing), so it's unit-testable and the I/O stays in main.ts.
// A `scope` prefixes worker lines (multi-agent); `streaming` means assistant TEXT was already written live via
// onToken, so we don't re-print it; `markdown` renders assistant answers through the markdown subset.

import type { AgentEvent } from "../agent/agent.ts";
import { type Theme, makeTheme } from "./theme.ts";
import { truncateToWidth, stringWidth, wrap } from "./width.ts";
import { renderMarkdown } from "./markdown.ts";
import { looksLikeDiff, renderDiff, diffStats, formatDiffStat, renderFileDiff } from "./diff.ts";
import { formatContextMeter } from "./meter.ts";
import { roundBox } from "./box.ts";
import type { DestructiveEffect } from "../permissions/destructiveEffects.ts";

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

/** Color a rendered todo checklist line-by-line (✓ done / ▶ current / rest dim). Shared by the transcript
 *  renderer and the pinned live checklist in the turn footer. */
export function colorizeTodoLines(content: string, t: Theme): string[] {
  return content.split("\n").map((l) => (l.includes("✓") ? t.ok(l) : l.includes("▶") ? t.accent(l) : t.dim(l)));
}

/** A short human label for a tool call — the key argument (path / pattern / command / query), for the live
 *  "running…" footer and the compact completed-read line. Display-only. */
export function toolCallLabel(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  const str = (k: string): string => (typeof a[k] === "string" ? (a[k] as string) : "");
  const first = str("command") || str("pattern") || str("path") || str("file") || str("query");
  const val = first || (Object.values(a).find((v) => typeof v === "string" && v) as string | undefined) || "";
  return val.length > 56 ? val.slice(0, 56) + "…" : val.replace(/\s+/g, " ");
}

/** One-line completed-tool status for the transcript: `✓ tool  label` (allow) or `✗ tool  reason` (deny/error).
 *  Used for tools whose full output isn't worth keeping in scrollback (a read), and for every failure. */
export function compactToolLine(tool: string, decision: string, label: string, content: string, t: Theme): string {
  if (decision === "deny" || content.startsWith("Error")) {
    const reason = content.replace(/\s+/g, " ").replace(/^Permission denied:\s*/i, "").replace(/^Error:\s*/i, "").slice(0, 88);
    return t.warn(`  ✗ ${tool}${label ? " " + label : ""}`) + (reason ? t.dim(`  ${reason}`) : "");
  }
  return t.ok(`  ✓ ${tool}`) + (label ? t.dim(`  ${label}`) : "");
}

/**
 * Render a present_plan payload as a rounded box that AUTO-SIZES to its content and WRAPS long notes to fit — no
 * text ever spills past the right border (the fixed-width version overflowed on long step notes). The box width is
 * the longest wrapped line + padding, clamped to the terminal; the title is accented, step notes are dimmed.
 */
export function renderPlanBox(content: string, cols: number, t: Theme): string {
  const maxW = Math.min(Math.max(30, cols - 2), 78);
  const textW = maxW - 4; // room between the borders after the single-space padding on each side
  const rows: { text: string; kind: "title" | "step" | "note" }[] = [];
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    const kind = line.startsWith("PLAN") ? "title" : /^\s{2,}/.test(line) ? "note" : "step";
    const indent = kind === "note" ? "   " : "";
    for (const piece of wrap(line.trim(), Math.max(8, textW - indent.length)).split("\n")) {
      rows.push({ text: indent + piece, kind });
    }
  }
  const longest = rows.reduce((m, r) => Math.max(m, stringWidth(r.text)), 0);
  const boxW = Math.min(maxW, Math.max(30, longest + 4)); // auto-size: shrink to the content, never exceed maxW
  const body = rows.map((r) => (r.kind === "title" ? t.accent(r.text) : r.kind === "note" ? t.dim(r.text) : r.text)).join("\n");
  return roundBox(body, boxW, t);
}

/**
 * A tidy summary box for a context compaction: what happened + the files this conversation touched (with a one-word
 * action each), so the user sees "which files, what state" at a glance instead of a bare one-liner. Auto-sizes +
 * truncates long paths. Pure.
 */
export function renderCompactionBox(
  info: { summarized: number; trimmedChars?: number; pct?: number },
  files: { path: string; action: string }[],
  cols: number,
  t: Theme,
): string {
  const boxW = Math.min(Math.max(30, cols - 2), 74);
  const textW = boxW - 4;
  const lines: string[] = [];
  const stats: string[] = [];
  if (info.summarized > 0) stats.push(`${info.summarized} message${info.summarized === 1 ? "" : "s"} summarized`);
  if (info.trimmedChars && info.trimmedChars > 0) stats.push(`trimmed ~${Math.round(info.trimmedChars / 1000)}k chars`);
  lines.push(t.accent("✦ Context compacted") + (stats.length ? t.dim("  " + stats.join(" · ")) : ""));
  if (typeof info.pct === "number") lines.push(t.dim(`now ~${Math.round(info.pct * 100)}% full — the summary is kept in context`));
  if (files.length) {
    lines.push(t.dim("files in this chat:"));
    for (const f of files.slice(0, 8)) {
      lines.push("  " + t.dim("• ") + truncateToWidth(f.path, textW - 12) + t.dim(`  (${f.action})`));
    }
    if (files.length > 8) lines.push(t.dim(`  • …and ${files.length - 8} more`));
  }
  return roundBox(lines.join("\n"), boxW, t);
}

/** Pull `{path, added, removed}` from every `● tool(path)  +N -M` diff header in a tool result. Pure. */
export function parseChangeHeaders(content: string): { path: string; added: number; removed: number }[] {
  const out: { path: string; added: number; removed: number }[] = [];
  const re = /●\s+\w+\(([^)]+)\)\s+\+(\d+)\s+-(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) out.push({ path: m[1], added: Number(m[2]), removed: Number(m[3]) });
  return out;
}

/** A compact "what changed this turn" block: a total, then one line per file with its +N/-M. Pure. */
/**
 * The "smart 2-factor" effect box for a DESTRUCTIVE command — shown in the permission prompt so a hurried user still
 * sees WHAT the command does before confirming. Auto-sizes + wraps like the plan/compaction boxes. Pure.
 */
export function renderEffectBox(effect: DestructiveEffect, cols: number, t: Theme): string {
  const boxW = Math.min(Math.max(30, cols - 2), 74);
  const textW = boxW - 4;
  const labelW = 8;
  const rows: string[] = [t.error(`⚠  ${effect.headline}`), ""];
  const addField = (label: string, value: string, valStyle: (s: string) => string = (x) => x): void => {
    const pieces = wrap(value, Math.max(8, textW - labelW)).split("\n");
    pieces.forEach((piece, i) => rows.push((i === 0 ? t.dim(label.padEnd(labelW)) : " ".repeat(labelW)) + valStyle(piece)));
  };
  if (effect.target) addField("Target", effect.target, t.bold);
  addField("Result", effect.result);
  addField("Scope", effect.scope);
  addField("Undo", (effect.reversible ? "✓ " : "✗ ") + effect.undoNote, effect.reversible ? t.dim : t.error);
  if (effect.saferAlt) addField("Safer", effect.saferAlt, t.dim);
  return roundBox(rows.join("\n"), boxW, t);
}

export function renderTurnChanges(changes: { path: string; added: number; removed: number }[], t: Theme): string {
  if (changes.length === 0) return "";
  const tot = changes.reduce((s, c) => ({ added: s.added + c.added, removed: s.removed + c.removed }), { added: 0, removed: 0 });
  const head = t.dim(`✎ changed ${changes.length} file${changes.length === 1 ? "" : "s"}  `) + formatDiffStat(tot.added, tot.removed, t);
  const rows = changes.map((c) => "  " + t.dim("· ") + c.path + "  " + formatDiffStat(c.added, c.removed, t));
  return [head, ...rows].join("\n");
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
      return pfx(colorizeTodoLines(e.content, t).join("\n"));
    }
    // the model presented its PLAN (plan mode's hand-off) → a rounded box the user can actually review
    if (e.tool === "present_plan" && !e.content.startsWith("Error")) {
      return pfx("\n" + renderPlanBox(e.content, ctx.cols, t) + "\n");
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
      const dl = renderDiff(e.content, t).split("\n"); // even a REAL diff is capped so a huge `git diff` can't flood
      const SHOW = 14;
      const body = dl.length > SHOW + 1 ? [...dl.slice(0, SHOW), t.dim(`  … +${dl.length - SHOW} lines`)].join("\n") : dl.join("\n");
      return pfx(t.dim(`  ↳ ${e.tool} `) + formatDiffStat(added, removed, t) + "\n" + body) + "\n";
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

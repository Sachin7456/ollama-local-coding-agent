// toolSummary — PURE: collapse a run of consecutive "silent" tool calls (a file read, a memory recall/write, a web
// search/fetch — tools whose per-call transcript line carried no detail beyond "did X") into ONE compact line:
//   "read 3 files · recalled 1 memory · wrote 2 memories · ran 2 web searches · fetched 1 page"
// Tools that carry real detail — a write/edit DIFF, a grep/bash OUTPUT, an error, the todo/plan boxes — are NOT
// aggregated; the caller keeps rendering those in full. SRP: counting + phrasing, no I/O. Extend by adding a CATS
// entry (open/closed) — the wiring picks up new aggregatable tools automatically.

export interface ToolRunItem {
  tool: string;
}

interface Category {
  verb: string;
  one: string; // singular noun
  many: string; // plural noun (irregular plurals handled here, e.g. memory → memories)
}

const CATS: Record<string, Category> = {
  read_file: { verb: "read", one: "file", many: "files" },
  recall: { verb: "recalled", one: "memory", many: "memories" },
  remember: { verb: "wrote", one: "memory", many: "memories" },
  web_search: { verb: "ran", one: "web search", many: "web searches" },
  web_fetch: { verb: "fetched", one: "page", many: "pages" },
};

/** True if this tool CAN aggregate (by name). Whether a specific RESULT folds also depends on its content — use
 *  `foldsIntoSummary`. */
export function isAggregatableTool(tool: string): boolean {
  return Object.prototype.hasOwnProperty.call(CATS, tool);
}

/**
 * True only for a plain SUCCESS whose content the user doesn't need to see (a read, a stored memory, a matched
 * recall). A result that carries a MESSAGE must NOT be silently folded/counted — it renders its own line:
 *  - a failure (`Error…`),
 *  - `remember`'s secret-guard REFUSAL (`Refused: …that looks like a credential…`) — folding it would both miscount
 *    it as "wrote 1 memory" AND swallow the security guidance,
 *  - a no-op `recall` (`No facts remembered yet` / `No … match`) — the user should see that nothing matched.
 */
export function foldsIntoSummary(tool: string, content: string): boolean {
  if (!isAggregatableTool(tool)) return false;
  const c = content.trimStart();
  // Web tools fail often and in many shapes (`web_search failed:`, `Redirected off-site…`, `No web results…`,
  // `…is not configured`, `Refused:`) — so INVERT the default: fold ONLY the known SUCCESS shape, and every other
  // outcome keeps its own visible line (the user must see a dead search backend, never a folded "ran 1 web search").
  if (tool === "web_search") return c.startsWith("Web search results for");
  if (tool === "web_fetch") return c.includes("[UNTRUSTED WEB CONTENT"); // wrapUntrusted marker (also the [note:…]-prefixed success)
  if (/^(Error|Refused)\b/i.test(c)) return false; // failures + secret-guard refusals stay visible
  if (tool === "recall" && /^No\b/i.test(c)) return false; // "No facts remembered yet" / "No … match" → show it
  return true;
}

const SHELL_TOOLS = new Set(["bash", "powershell"]);
/** A shell command tool whose full stdout would otherwise flood the transcript. */
export function isShellTool(tool: string): boolean {
  return SHELL_TOOLS.has(tool);
}

// A shell tool_result is framed by tools.formatShellOutput as `[timed out after …; ]exit code: N\n<output>`.
const SHELL_FRAME = /^(?:timed out after \d+ms; )?exit code: -?\d+\r?\n/;
/** Only a SUCCESS (exit 0, no timeout) may collapse — a failed command must stay visible in full. */
export function isShellSuccess(content: string): boolean {
  return /^exit code: 0(?:\r?\n|$)/.test(content);
}

/** One-line receipt for a shell command's output (the flood fix): `ran <cmd> — N lines`. The MODEL still receives the
 *  full stdout — only the transcript is collapsed. `label` is the command (footer path) or the tool name (fallback).
 *  Counts REAL output lines only — strips the `exit code: N` framing header and treats `(no output)` as zero. */
export function shellResultSummary(label: string, content: string): string {
  const body = content.replace(SHELL_FRAME, "").replace(/\s+$/, "");
  const n = !body || body === "(no output)" ? 0 : body.split("\n").length;
  const cmd = (label || "command").trim();
  const shown = cmd.length > 60 ? cmd.slice(0, 59) + "…" : cmd;
  return `ran ${shown} — ${n === 0 ? "no output" : `${n} line${n === 1 ? "" : "s"}`}`;
}

const SEARCH_TOOLS = new Set(["find_files", "grep"]);
/** A file/text search tool whose result LIST would otherwise dump into the transcript. */
export function isSearchTool(tool: string): boolean {
  return SEARCH_TOOLS.has(tool);
}

/** One-line receipt for a find_files/grep result: `find_files <pat> — 3 files` / `grep <pat> — no matches`. The MODEL
 *  still gets the full list — only the transcript collapses. `label` is the search pattern (footer) or the tool name
 *  (fallback → omitted). Counts real result lines, ignoring a trailing `… (N more)` / `… (stopped at N)` note. */
export function searchResultSummary(tool: string, label: string, content: string): string {
  const c = content.trimStart();
  const one = tool === "grep" ? "match" : "file";
  const many = tool === "grep" ? "matches" : "files";
  const p = (label ?? "").trim();
  const pat = p && p !== tool ? " " + (p.length > 44 ? p.slice(0, 43) + "…" : p) : "";
  if (c.startsWith("No files match") || c.startsWith("No matches for")) return `${tool}${pat} — no matches`;
  const lines = c.split("\n").filter((l) => l.trim() !== "");
  // a truncation note is `... (N more…)` / `... (stopped at N…)` — require the "... (" so a result line on a file
  // literally named `...foo` (grep scans hidden FILES) isn't mistaken for the note and dropped from the count
  const more = (lines[lines.length - 1] ?? "").trimStart().startsWith("... (");
  const n = more ? Math.max(0, lines.length - 1) : lines.length;
  return `${tool}${pat} — ${n}${more ? "+" : ""} ${n === 1 && !more ? one : many}`;
}

/** True when a tool result should collapse to a one-line receipt (shell stdout / a search LIST) instead of dumping the
 *  full body into the transcript. A denial, an Error, or a failed shell command returns false → the caller keeps it
 *  visible in full. Unifies the shell + search receipt paths so the render sites gate on one predicate. */
export function collapsesToReceipt(tool: string, decision: string, content: string): boolean {
  // Match a REAL tool error precisely (`Error: …`), NOT a valid search result whose first line is a path like
  // `Error.ts` — a filename can't contain the `: ` that every tool's error message carries.
  if (decision === "deny" || content.startsWith("Error: ")) return false;
  if (isShellTool(tool)) return isShellSuccess(content); // a failed command (non-zero exit / timeout) stays visible
  if (isSearchTool(tool)) return true; //                   any successful find_files/grep result collapses
  return false;
}

/** The receipt text for a collapsible result (shell or search), without the leading `↳ `. */
export function resultReceipt(tool: string, label: string, content: string): string {
  return isSearchTool(tool) ? searchResultSummary(tool, label, content) : shellResultSummary(label, content);
}

/**
 * Build the compact summary for a run of tool items (order = first appearance of each category). Non-aggregatable
 * tools are ignored; returns "" when there is nothing to summarize.
 */
export function summarizeToolRun(items: ToolRunItem[]): string {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!isAggregatableTool(item.tool)) continue;
    if (!counts.has(item.tool)) order.push(item.tool);
    counts.set(item.tool, (counts.get(item.tool) ?? 0) + 1);
  }
  return order
    .map((tool) => {
      const c = CATS[tool];
      const n = counts.get(tool) ?? 0;
      return `${c.verb} ${n} ${n === 1 ? c.one : c.many}`;
    })
    .join(" · ");
}

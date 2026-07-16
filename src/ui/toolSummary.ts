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

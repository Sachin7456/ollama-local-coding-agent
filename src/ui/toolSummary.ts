// toolSummary — PURE: collapse a run of consecutive "silent" tool calls (a file read, a memory recall/write — tools
// whose per-call transcript line carried no detail beyond "did X") into ONE compact line:
//   "read 3 files · recalled 1 memory · wrote 2 memories"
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
  if (/^(Error|Refused)\b/i.test(c)) return false; // failures + secret-guard refusals stay visible
  if (tool === "recall" && /^No\b/i.test(c)) return false; // "No facts remembered yet" / "No … match" → show it
  return true;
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

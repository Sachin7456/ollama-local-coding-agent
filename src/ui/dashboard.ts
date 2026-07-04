// dashboard — a PURE multi-agent status aggregator + renderer (SRP: aggregation + display; no I/O). Shows per-agent
// activity + token use and overall totals (total tokens, completed/total) for orchestrator / deep fan-out runs. The
// live pinned panel is wired later; this core is unit-testable — no terminal.

import { type Theme, makeTheme } from "./theme.ts";
import { compactTokens } from "./statusline.ts";
import { truncateToWidth } from "./width.ts";

export interface AgentStat {
  label: string;
  tokens: number; // tokens used by this agent so far
  done: boolean;
}

export interface SubagentRow {
  label: string;
  task: string;
  tokens: number;
  done: boolean;
}

/**
 * The LIVE subagent panel (pinned in the footer during a multi-agent turn): a header + one row per worker showing
 * its task, a running token count, and a ✓ when it finishes. Pure → returns the lines; the caller pins them.
 */
export function renderSubagentPanel(agents: SubagentRow[], cols: number, theme: Theme = makeTheme(false)): string[] {
  if (agents.length === 0) return [];
  const done = agents.filter((a) => a.done).length;
  const lines = [theme.dim(`  subagents (${done}/${agents.length}):`)];
  const taskWidth = Math.max(16, cols - 26);
  for (const a of agents) {
    const glyph = a.done ? theme.ok("✓") : theme.accent("▸");
    const tok = a.tokens > 0 ? theme.dim(` · ${compactTokens(a.tokens)} tok`) : a.done ? "" : theme.dim(" · …");
    lines.push(`  ${glyph} ${theme.accent(a.label)}  ${truncateToWidth(a.task, taskWidth)}${tok}`);
  }
  return lines;
}

export interface DashboardTotals {
  done: number;
  total: number;
  tokens: number;
}

export function dashboardTotals(agents: AgentStat[]): DashboardTotals {
  return {
    done: agents.filter((a) => a.done).length,
    total: agents.length,
    tokens: agents.reduce((sum, a) => sum + Math.max(0, a.tokens), 0),
  };
}

export function renderDashboard(agents: AgentStat[], theme: Theme = makeTheme(false)): string {
  const tot = dashboardTotals(agents);
  const header = theme.dim(`agents ${tot.done}/${tot.total} · ${compactTokens(tot.tokens)} tok total`);
  const rows = agents.map((a) => {
    const mark = a.done ? theme.ok("✓") : theme.accent("●");
    return `  ${mark} ${a.label}  ${theme.dim(`${compactTokens(a.tokens)} tok`)}`;
  });
  return [header, ...rows].join("\n");
}

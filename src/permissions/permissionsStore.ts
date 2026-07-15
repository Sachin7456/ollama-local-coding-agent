// Persistence for "always allow" rules so the auto-approve set grows WITHOUT code edits.
// PER-PROJECT store at <harnessDir>/projects/<projectKey>/permissions.json (dir override via QWEN_HARNESS_DIR,
// like sessions). Per-project so an "always allow" granted in one project never auto-approves in another. The
// store lives under the user dir (NOT in the repo), so a cloned repo can't ship approvals (no supply-chain
// surface) and no workspace-trust prompt is needed. The dangerous-command deny floor lives in code and is NEVER
// persisted here — a remembered allow can never override it (decide() checks deny before allow).

import fs from "node:fs";
import path from "node:path";
import { projectDir } from "../state/session.ts";
import type { PermissionRule } from "./permissions.ts";

/** Serialized form (no functions, so it round-trips as JSON). A rule carries EITHER a `commandPrefix` (bash/powershell,
 * cross-session) OR a `host` (a web tool's per-domain "always allow"). `session` tags the granting session so web-host
 * grants can be scoped to it (see `loadPermissionRules`). All value fields optional for backward-compat. */
export interface StoredRule {
  tool: string;
  commandPrefix?: string;
  host?: string;
  session?: string;
}

function storePath(cwd: string): string {
  return path.join(projectDir(cwd), "permissions.json");
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isSelector = (v: unknown): v is string => typeof v === "string" && v.length > 0; // a real, NON-empty selector
function readStored(cwd: string): StoredRule[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath(cwd), "utf8")) as { allow?: StoredRule[] };
    if (!Array.isArray(parsed.allow)) return [];
    // Require a tool name + a real NON-EMPTY selector (commandPrefix OR host) — a bare {tool} (or host:"") would
    // auto-allow EVERY call of that tool. Exception: `web_search` is intentionally per-tool (one configured backend), so
    // a tool-only web_search row is valid. Other fields must be string-or-absent (a non-string host/session → dropped).
    return parsed.allow.filter(
      (r) => r && isStr(r.tool) && (isSelector(r.commandPrefix) || isSelector(r.host) || r.tool === "web_search") &&
        (r.commandPrefix === undefined || isStr(r.commandPrefix)) &&
        (r.host === undefined || isStr(r.host)) && (r.session === undefined || isStr(r.session)),
    );
  } catch {
    return []; // no file / unreadable / malformed → no remembered rules (fail-safe)
  }
}

/** Remembered allow rules for THIS project as PermissionRules (ready for PermissionEngine.addAllowRule). A `commandPrefix`
 * rule loads unconditionally (bash/powershell, cross-session); a WEB grant (a `host` rule, or a tool-only `web_search`
 * rule) loads ONLY for the CURRENT session (`sessionId`) — per-domain web grants are session-scoped, so a new session
 * re-asks. */
export function loadPermissionRules(cwd: string, sessionId?: string): PermissionRule[] {
  return readStored(cwd)
    .filter((r) => r.commandPrefix !== undefined || r.session === sessionId) // web grants (no commandPrefix) are session-scoped
    .map((r) => ({
      tool: r.tool,
      decision: "allow" as const,
      commandPrefix: r.commandPrefix,
      host: r.host,
      reason: `remembered (always allow${r.session ? `, session ${r.session}` : ""})`,
    }));
}

const STORE_VERSION = 1; // bump + migrate in readStored() if the on-disk shape ever changes

/** Append a remembered allow rule for THIS project (deduped on tool + selector) and persist atomically. `rule` carries a
 * `commandPrefix` (bash/powershell), a `host` (web_fetch per-domain), or neither (web_search per-tool), optionally with
 * the granting `session`. False on write failure. */
export function rememberAllowRule(rule: StoredRule, cwd: string): boolean {
  const rules = readStored(cwd);
  if (rules.some((r) => r.tool === rule.tool && r.commandPrefix === rule.commandPrefix && r.host === rule.host)) return true;
  rules.push(rule);
  try {
    const file = storePath(cwd);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: STORE_VERSION, allow: rules }, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

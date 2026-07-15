// CLI argument parsing + `.env` feature-flag fallbacks. Extracted from main.ts so it unit-tests WITHOUT booting the app
// (importing main.ts runs main()). A CLI flag always wins; when a flag is absent, a QWEN_HARNESS_* env var can enable it.

import { isPermissionMode, PERMISSION_MODES, type PermissionMode } from "../permissions/permissions.ts";

export interface CliArgs {
  model?: string;
  worker?: string;
  task?: string;
  mode: PermissionMode;
  modeSet: boolean; // true iff --mode was given on the CLI — distinguishes an EXPLICIT `--mode default` from "unset"
  multi: boolean;
  resume?: string;
  listSessions: boolean;
  maxTurns?: number;
  json: boolean; //   --json / --output-format json: emit one JSON event per line (clean for scripts/piping)
  verify?: string; // --verify "<cmd>": run this check after each completed task; on failure the agent fixes it (M15)
  web: boolean; //    --web: enable the opt-in web_fetch/web_search tools (off by default — untrusted-content + exfil, M11)
}

export function parseArgs(argv: string[]): CliArgs {
  let model: string | undefined;
  let worker: string | undefined;
  let mode: PermissionMode = "default";
  let modeSet = false;
  let multi = false;
  let resume: string | undefined;
  let listSessions = false;
  let maxTurns: number | undefined;
  let json = false;
  let verify: string | undefined;
  let web = false;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--model" || a === "-m") model = argv[++i];
    else if (a === "--worker") worker = argv[++i];
    else if (a === "--mode") {
      const m = argv[++i];
      if (m !== undefined && isPermissionMode(m)) { mode = m; modeSet = true; }
      else {
        console.error(`⛔ invalid --mode "${m}". Valid: ${PERMISSION_MODES.join(", ")}`);
        process.exit(1);
      }
    } else if (a === "--multi") multi = true;
    else if (a === "--max-turns") {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) maxTurns = Math.trunc(n);
    } else if (a === "--resume" || a === "-r") resume = argv[++i];
    else if (a === "--list-sessions") listSessions = true;
    else if (a === "--verify") verify = argv[++i];
    else if (a === "--web") web = true;
    else if (a === "--json") json = true;
    else if (a === "--output-format") {
      const f = argv[++i];
      if (f === "json") json = true;
      else if (f !== "text" && f !== undefined) {
        console.error(`⛔ invalid --output-format "${f}". Valid: text, json`);
        process.exit(1);
      }
    } else if (a.startsWith("-") && a !== "-" && !/^-\d/.test(a)) {
      console.error(`⛔ unknown flag "${a}". Valid: --model, --worker, --mode, --multi, --max-turns, --resume, --list-sessions, --verify, --web, --json, --output-format`);
      process.exit(1);
    } else rest.push(a);
  }
  return { model, worker, task: rest.join(" ").trim() || undefined, mode, modeSet, multi, resume, listSessions, maxTurns, json, verify, web };
}

/** "1" / "true" / "yes" / "on" (case-insensitive) → true; anything else (incl. undefined / "0" / "") → false. */
function truthy(v: string | undefined): boolean {
  return v !== undefined && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

/**
 * Apply QWEN_HARNESS_* env fallbacks for FEATURE TOGGLES. A CLI flag ALWAYS wins; env only enables a feature when its
 * flag was absent. This is the ONE place feature-controls become `.env`-configurable — to make a NEW feature toggle
 * env-controllable, add a single line here reading `QWEN_HARNESS_<NAME>`. (`--model`/`HARNESS_MODEL` and
 * `--max-turns`/`QWEN_HARNESS_MAX_TURNS` already have their own env fallbacks elsewhere.)
 */
export function applyEnvFlags(args: CliArgs, env: NodeJS.ProcessEnv = process.env): CliArgs {
  if (!args.web && truthy(env.QWEN_HARNESS_WEB)) args.web = true; //     enable web_fetch/web_search from .env
  if (!args.multi && truthy(env.QWEN_HARNESS_MULTI)) args.multi = true; // enable multi-agent mode from .env
  if (!args.json && truthy(env.QWEN_HARNESS_JSON)) args.json = true; //   JSONL output from .env
  // Gate on modeSet (NOT on the value "default"): an explicit `--mode default` must beat a stale `QWEN_HARNESS_MODE=bypass`.
  // Setting modeSet here too gives clean precedence CLI > env > prefs.defaultMode (the pref can't override an env mode).
  const envMode = env.QWEN_HARNESS_MODE?.trim();
  if (!args.modeSet && envMode && isPermissionMode(envMode)) { args.mode = envMode; args.modeSet = true; }
  const envVerify = env.QWEN_HARNESS_VERIFY?.trim();
  if (args.verify === undefined && envVerify) args.verify = envVerify; //  the verify gate command from .env
  return args;
}

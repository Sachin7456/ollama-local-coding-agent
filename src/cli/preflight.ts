// Preflight — a one-time startup check so the harness fails with helpful guidance
// instead of a cryptic crash when a prerequisite is missing.
//
// It runs ONCE at startup (see main.ts). It is not called during the agent loop,
// so it adds no per-turn latency.
//
// Checks: Node version (for native type-stripping), Ollama reachable, and that the
// required model(s) are pulled. Each failure includes the simplest fix.

import os from "node:os";

/**
 * Best-effort RAM headroom check for multi-model (multi-agent) runs. Sums the chosen models' `approxSizeGB`
 * (+ ~20% for KV cache / framework overhead) and compares to total system RAM; returns a WARNING string if it
 * likely won't fit, else null. Honest + zero-dep: it only WARNS (we can't reliably read GPU VRAM cross-platform
 * without a dependency, and setting OLLAMA_* env vars from this client has no effect on an already-running
 * Ollama server — see ROADMAP M13 for real memory-aware enforcement). Pure (totalMemBytes injectable) → testable.
 */
export function checkMemoryHeadroom(
  requiredModels: string[],
  models: Record<string, { approxSizeGB?: number }>,
  totalMemBytes: number = os.totalmem(),
): string | null {
  let sumGB = 0;
  let counted = 0;
  for (const tag of requiredModels) {
    const gb = models[tag]?.approxSizeGB;
    if (typeof gb === "number" && gb > 0) {
      sumGB += gb;
      counted++;
    }
  }
  if (sumGB <= 0) return null; // unknown sizes — don't guess
  const neededGB = sumGB * 1.2;
  const haveGB = totalMemBytes / 1e9;
  if (neededGB <= haveGB) return null;
  const multi = counted > 1; // A9: singular vs plural advice (a single oversized model now warns too)
  const subject = multi ? "the selected models need" : "the selected model needs";
  const action = multi ? "loading them together" : "loading it";
  const advice = multi
    ? "Use a smaller model, single-agent mode, or fewer models."
    : "Use a smaller model or a lighter quantization.";
  return (
    `${subject} ~${neededGB.toFixed(1)} GB but this machine has ~${haveGB.toFixed(1)} GB RAM — ` +
    `${action} may exhaust memory and kill the run. ${advice}`
  );
}

export interface PreflightInput {
  baseUrl: string;
  /** models that MUST be installed (active + worker) — missing = fatal. */
  requiredModels: string[];
  /** models declared (e.g. in a models file) but not necessarily used now — missing = warning. */
  optionalModels?: string[];
}

export interface PreflightResult {
  ok: boolean;
  problems: string[];
  /** non-fatal notices (e.g. a declared-but-not-pulled model). */
  warnings: string[];
}

/** Minimum Node that supports `--experimental-strip-types` + `node:test`. */
const MIN_NODE = [22, 6];

function nodeVersionProblem(versionString: string): string | null {
  const m = versionString.match(/^v?(\d+)\.(\d+)/);
  if (!m) return null; // unknown format — don't block
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  if (ok) return null;
  return (
    `Node.js ${MIN_NODE[0]}.${MIN_NODE[1]}+ is required (you have ${versionString}).\n` +
    `  • Upgrade Node from https://nodejs.org (LTS or current).`
  );
}

/**
 * Run the checks. `fetchImpl` is injectable so this is unit-testable without a real
 * server. Uses a short timeout so a down server doesn't hang startup.
 */
export async function preflight(
  input: PreflightInput,
  fetchImpl: typeof fetch = fetch,
  nodeVersion: string = process.version,
): Promise<PreflightResult> {
  const problems: string[] = [];
  const warnings: string[] = [];

  const nodeProblem = nodeVersionProblem(nodeVersion);
  if (nodeProblem) problems.push(nodeProblem);

  let reachable = false;
  let installed: string[] = [];
  try {
    const res = await fetchImpl(`${input.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      reachable = true;
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      installed = Array.isArray(json.models) ? json.models.map((m) => m.name ?? "").filter(Boolean) : [];
    }
  } catch {
    /* not reachable */
  }

  if (!reachable) {
    problems.push(
      `Ollama is not reachable at ${input.baseUrl}.\n` +
        `  • Install Ollama:  https://ollama.com/download\n` +
        `  • Then start it:   ollama serve`,
    );
  } else {
    for (const m of input.requiredModels) {
      if (!installed.includes(m)) {
        problems.push(`Required model "${m}" is not installed.\n  • Get it with:  ollama pull ${m}`);
      }
    }
    for (const m of input.optionalModels ?? []) {
      if (!installed.includes(m) && !input.requiredModels.includes(m)) {
        warnings.push(`Model "${m}" is listed in your models file but not installed yet (run: ollama pull ${m}).`);
      }
    }
  }

  return { ok: problems.length === 0, problems, warnings };
}

/** Pretty-print preflight problems for the CLI. */
export function formatPreflight(result: PreflightResult): string {
  if (result.ok) return "";
  return (
    "\n⛔ qwen-harness can't start — please fix the following:\n\n" +
    result.problems.map((p) => `• ${p}`).join("\n\n") +
    "\n"
  );
}

/** A remote (`/v1` compat) model to validate at startup. */
export interface RemoteTarget {
  tag: string; // the model tag (used to build the probe client)
  name: string; // the wire model name to look for in the provider's catalog
  baseUrl: string; // the compat endpoint (ends in /v1)
  apiKeyEnv?: string; // env var holding the API key (its NAME, not the key)
}

/**
 * Startup check for REMOTE (`/v1` compat) models — the analogue of `preflight()` for providers instead of local
 * Ollama. A remote-only user (no Ollama) otherwise gets NO validation. `listModelsFor` is injected (main.ts passes a
 * real `clientFor(tag).listModels`) so this stays unit-testable with a fake — no network, no import of the client here.
 *
 * Hard failures (BLOCK start): a missing API key, an auth rejection (401/403), or an unreachable endpoint.
 * Soft failures (WARN, start proceeds): the model isn't in the provider's list, or the provider doesn't support listing
 * (any other HTTP status — the endpoint answered, so it's reachable, and the model is tried at call time).
 */
export async function remotePreflight(
  targets: RemoteTarget[],
  listModelsFor: (target: RemoteTarget, signal?: AbortSignal) => Promise<string[]>,
  timeoutMs: number = 5000,
): Promise<PreflightResult> {
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const t of targets) {
    if (t.apiKeyEnv && !process.env[t.apiKeyEnv]) {
      problems.push(
        `Missing API key for ${t.baseUrl}.\n` + `  • Set ${t.apiKeyEnv} in your .env (see .env.example).`,
      );
      continue; // no point probing a compat endpoint without its key
    }
    try {
      const ids = await listModelsFor(t, AbortSignal.timeout(timeoutMs));
      // Ollama-convention names: `x` and `x:latest` are the same model — an Ollama-backed /v1 gateway lists
      // "glm-4.7-flash:latest" while the config says "glm-4.7-flash" (or vice versa). Don't warn on that pair.
      const bare = (s: string): string => (s.endsWith(":latest") ? s.slice(0, -":latest".length) : s);
      if (Array.isArray(ids) && ids.length > 0 && !ids.some((id) => id === t.name || bare(id) === bare(t.name))) {
        warnings.push(
          `Model "${t.name}" isn't in ${t.baseUrl}'s model list — the provider may not advertise it; it will be tried at call time.`,
        );
      }
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        problems.push(
          `Authentication failed for ${t.baseUrl} (HTTP ${status}).\n` +
            `  • Check ${t.apiKeyEnv ?? "your API key"} in your .env.`,
        );
      } else if (typeof status === "number") {
        warnings.push(
          `Couldn't list models at ${t.baseUrl} (HTTP ${status}) — the endpoint is reachable; the model will be tried at call time.`,
        );
      } else {
        problems.push(
          `${t.baseUrl} is not reachable.\n` + `  • Check the baseUrl and your network connection.`,
        );
      }
    }
  }
  return { ok: problems.length === 0, problems, warnings };
}

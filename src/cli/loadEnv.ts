// Zero-dependency .env loader.
//
// Imported FIRST by main.ts (before config) so values in a local .env file are in
// process.env before anything reads them. Existing env vars are NOT overwritten, so
// real environment variables always win. No secrets ship in the repo; .env is
// git-ignored, and .env.example documents the available keys.
//
// LOOKUP ORDER (nearest wins, because already-set keys are never overwritten):
//   1. the folder you LAUNCH from      (per-project overrides)
//   2. ~/.qwen-harness/.env            (your global settings)
//   3. the folder the harness LIVES in (the clone's own .env)
// Without 2/3, launching from any other directory silently lost every setting —
// pinned mode, model registry, provider keys — which read as the tool "breaking".

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Parse .env text into a key->value map. Pure + testable. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    let key = line.slice(0, eq).trim();
    if (key.startsWith("export ")) key = key.slice("export ".length).trim(); // shell-style `export FOO=bar`
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(" #"); // strip an inline comment on an unquoted value: `KEY=val # note`
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    out[key] = value;
  }
  return out;
}

/** Load a .env file (default ./.env) into process.env without overwriting existing vars. */
export function loadDotEnv(file = ".env"): void {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return; // no .env — perfectly fine
  }
  for (const [key, value] of Object.entries(parseDotEnv(text))) {
    // Treat an empty value (e.g. the `KEY=` placeholder lines in .env.example) as UNSET, so the
    // code's defaults apply. Otherwise an empty string would override a default — e.g. an empty
    // QWEN_HARNESS_MODELS_FILE made the path resolve to the project dir → "could not read".
    if (value !== "" && process.env[key] === undefined) process.env[key] = value;
  }
}

/** The folder this clone lives in (this file is src/cli/loadEnv.ts → two levels up). */
export function installRootDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** The .env lookup chain, nearest first (see the header note). Deduped when the launch folder IS the clone. */
export function dotEnvCandidates(cwd = process.cwd()): string[] {
  const files = [path.join(cwd, ".env"), path.join(os.homedir(), ".qwen-harness", ".env"), path.join(installRootDir(), ".env")];
  return [...new Set(files.map((f) => path.resolve(f)))];
}

// Side effect on import: load the whole chain — earlier files win because existing keys are never overwritten.
for (const file of dotEnvCandidates()) loadDotEnv(file);

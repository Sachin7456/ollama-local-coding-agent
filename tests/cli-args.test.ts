// Auto-tests: CLI arg parsing + the QWEN_HARNESS_* env feature-flag fallbacks. Pure — no app boot, no env mutation
// (env is passed in).

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, applyEnvFlags } from "../src/cli/args.ts";

test("parseArgs: parses the feature flags + the positional task", () => {
  const a = parseArgs(["--web", "--multi", "--json", "--mode", "bypass", "--verify", "npm test", "hello", "world"]);
  assert.equal(a.web, true);
  assert.equal(a.multi, true);
  assert.equal(a.json, true);
  assert.equal(a.mode, "bypass");
  assert.equal(a.verify, "npm test");
  assert.equal(a.task, "hello world");
});

test("applyEnvFlags: env enables each toggle when the CLI flag is absent", () => {
  const a = applyEnvFlags(parseArgs([]), {
    QWEN_HARNESS_WEB: "1",
    QWEN_HARNESS_MULTI: "yes",
    QWEN_HARNESS_JSON: "on",
    QWEN_HARNESS_MODE: "acceptEdits",
    QWEN_HARNESS_VERIFY: "npm run check",
  });
  assert.equal(a.web, true);
  assert.equal(a.multi, true);
  assert.equal(a.json, true);
  assert.equal(a.mode, "acceptEdits");
  assert.equal(a.verify, "npm run check");
});

test("applyEnvFlags: a CLI flag ALWAYS wins over env (both directions)", () => {
  const a = applyEnvFlags(parseArgs(["--mode", "plan", "--verify", "cli-cmd"]), {
    QWEN_HARNESS_MODE: "bypass", //   ignored — CLI set --mode plan
    QWEN_HARNESS_VERIFY: "env-cmd", // ignored — CLI set --verify
    QWEN_HARNESS_WEB: "1", //          applies — CLI did NOT set --web
  });
  assert.equal(a.mode, "plan", "CLI --mode wins over env");
  assert.equal(a.verify, "cli-cmd", "CLI --verify wins over env");
  assert.equal(a.web, true, "env still enables a toggle the CLI left off");
});

test("applyEnvFlags: truthy variants on; falsey/blank/undefined off", () => {
  for (const v of ["1", "true", "TRUE", "yes", "on", "  On "]) {
    assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_WEB: v }).web, true, `should enable: "${v}"`);
  }
  for (const v of ["0", "false", "no", "", undefined]) {
    assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_WEB: v }).web, false, `should NOT enable: "${v}"`);
  }
});

test("applyEnvFlags: an invalid QWEN_HARNESS_MODE is ignored (stays default)", () => {
  assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_MODE: "banana" }).mode, "default");
});

test("applyEnvFlags: an EXPLICIT --mode default BEATS a stale env bypass (the footgun fix)", () => {
  const a = applyEnvFlags(parseArgs(["--mode", "default"]), { QWEN_HARNESS_MODE: "bypass" });
  assert.equal(a.mode, "default", "explicit --mode default must NOT be overridden by env bypass");
  assert.equal(a.modeSet, true, "the CLI set the mode → env is skipped");
});

test("applyEnvFlags: env sets mode ONLY when the CLI didn't; env-set marks modeSet (so a pref can't override it)", () => {
  const a = applyEnvFlags(parseArgs([]), { QWEN_HARNESS_MODE: "bypass" });
  assert.equal(a.mode, "bypass");
  assert.equal(a.modeSet, true, "env-set mode is marked set → prefs.defaultMode can't override");
  assert.equal(applyEnvFlags(parseArgs([]), {}).modeSet, false, "neither CLI nor env → modeSet false (a pref may apply)");
});

test("applyEnvFlags: whitespace is trimmed for MODE + VERIFY; whitespace-only stays unset", () => {
  assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_MODE: "  bypass  " }).mode, "bypass");
  assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_VERIFY: "  npm test  " }).verify, "npm test");
  assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_VERIFY: "   " }).verify, undefined, "whitespace-only verify → unset");
  assert.equal(applyEnvFlags(parseArgs([]), { QWEN_HARNESS_MODE: "   " }).mode, "default", "whitespace-only mode → default");
});

test("applyEnvFlags: an empty env leaves everything as parsed", () => {
  const a = applyEnvFlags(parseArgs(["--web"]), {});
  assert.equal(a.web, true);
  assert.equal(a.multi, false);
  assert.equal(a.mode, "default");
  assert.equal(a.verify, undefined);
});

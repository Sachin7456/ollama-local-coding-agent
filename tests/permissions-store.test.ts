// Auto-tests: persisted "always allow" rule store. Zero deps; uses a temp QWEN_HARNESS_DIR — no model.
// The store is PER-PROJECT (keyed by cwd) so approvals never leak across unrelated projects.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadPermissionRules, rememberAllowRule } from "../src/permissions/permissionsStore.ts";
import { projectDir } from "../src/state/session.ts";

let tmp = "";
let cwd = ""; // a stable per-project key for these tests
const saved = process.env.QWEN_HARNESS_DIR;

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "qh-perms-"));
  process.env.QWEN_HARNESS_DIR = tmp;
  cwd = path.join(tmp, "proj");
});

after(async () => {
  if (saved === undefined) delete process.env.QWEN_HARNESS_DIR;
  else process.env.QWEN_HARNESS_DIR = saved;
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

test("store: empty when no file exists", () => {
  assert.deepEqual(loadPermissionRules(cwd), []);
});

test("store: rememberAllowRule persists + loadPermissionRules round-trips (deduped)", () => {
  assert.equal(rememberAllowRule({ tool: "bash", commandPrefix: "npm test" }, cwd), true);
  assert.equal(rememberAllowRule({ tool: "powershell", commandPrefix: "Get-Process" }, cwd), true);
  assert.equal(rememberAllowRule({ tool: "bash", commandPrefix: "npm test" }, cwd), true); // dedupe — no second entry
  const rules = loadPermissionRules(cwd);
  assert.equal(rules.length, 2);
  assert.ok(rules.every((r) => r.decision === "allow" && typeof r.commandPrefix === "string"));
  assert.ok(rules.some((r) => r.tool === "bash" && r.commandPrefix === "npm test"));
  assert.ok(rules.some((r) => r.tool === "powershell" && r.commandPrefix === "Get-Process"));
});

test("store: persists a schema version and leaves no temp file (atomic write)", async () => {
  assert.equal(rememberAllowRule({ tool: "bash", commandPrefix: "ls -la" }, cwd), true);
  const dir = projectDir(cwd);
  const raw = JSON.parse(await fs.readFile(path.join(dir, "permissions.json"), "utf8"));
  assert.equal(raw.version, 1);
  assert.ok(Array.isArray(raw.allow) && raw.allow.some((r: { commandPrefix: string }) => r.commandPrefix === "ls -la"));
  await assert.rejects(fs.stat(path.join(dir, "permissions.json.tmp"))); // temp file must not linger
});

test("store: an OLD versionless {allow:[…]} file still loads (forward-compat)", async () => {
  const dir = projectDir(cwd);
  await fs.writeFile(
    path.join(dir, "permissions.json"),
    JSON.stringify({ allow: [{ tool: "bash", commandPrefix: "git status" }] }),
  );
  assert.ok(loadPermissionRules(cwd).some((r) => r.commandPrefix === "git status"));
});

test("store: rules are PER-PROJECT (an approval in project A doesn't apply in project B)", () => {
  const projA = path.join(tmp, "alpha");
  const projB = path.join(tmp, "beta");
  assert.equal(rememberAllowRule({ tool: "bash", commandPrefix: "rm -rf node_modules" }, projA), true);
  assert.ok(loadPermissionRules(projA).some((r) => r.commandPrefix === "rm -rf node_modules"));
  assert.equal(loadPermissionRules(projB).length, 0); // isolated — does not carry into project B
});

test("store: a web_fetch HOST grant is SESSION-SCOPED (loads for its session, not another; a command prefix is not)", () => {
  const proj = path.join(tmp, "websess");
  assert.equal(rememberAllowRule({ tool: "web_fetch", host: "example.com", session: "sessAAA" }, proj), true);
  assert.equal(rememberAllowRule({ tool: "bash", commandPrefix: "echo hi", session: "sessAAA" }, proj), true);
  const same = loadPermissionRules(proj, "sessAAA");
  assert.ok(same.some((r) => r.tool === "web_fetch" && r.host === "example.com"), "host grant loads for its own session");
  assert.ok(same.some((r) => r.tool === "bash" && r.commandPrefix === "echo hi"));
  const other = loadPermissionRules(proj, "sessBBB");
  assert.ok(!other.some((r) => r.tool === "web_fetch"), "host grant does NOT load for a different session");
  assert.ok(other.some((r) => r.tool === "bash" && r.commandPrefix === "echo hi"), "a command prefix stays cross-session");
  assert.ok(!loadPermissionRules(proj, undefined).some((r) => r.tool === "web_fetch"), "no session → host grant not loaded");
});

test("store: a web_search grant is per-tool (no selector) + session-scoped; a bare non-web tool is rejected", async () => {
  const proj = path.join(tmp, "searchsess");
  assert.equal(rememberAllowRule({ tool: "web_search", session: "sX" }, proj), true);
  assert.ok(loadPermissionRules(proj, "sX").some((r) => r.tool === "web_search" && r.host === undefined && r.commandPrefix === undefined));
  assert.ok(!loadPermissionRules(proj, "sY").some((r) => r.tool === "web_search"), "web_search grant is session-scoped");
  // a hand-edited bare {tool:"bash"} (no selector) must be rejected on read — it would auto-allow ALL bash.
  const dir = projectDir(proj);
  await fs.writeFile(path.join(dir, "permissions.json"), JSON.stringify({ version: 1, allow: [{ tool: "bash" }, { tool: "web_search", session: "sX" }] }));
  assert.ok(!loadPermissionRules(proj, "sX").some((r) => r.tool === "bash"), "a bare {tool:bash} row is dropped as malformed");
  assert.ok(loadPermissionRules(proj, "sX").some((r) => r.tool === "web_search"), "a tool-only web_search row is kept");
});

test("store: a poisoned host row (non-string or empty) is dropped; a valid host is kept", async () => {
  const proj = path.join(tmp, "poison");
  const dir = projectDir(proj);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "permissions.json"), JSON.stringify({ version: 1, allow: [
    { tool: "web_fetch", host: 123, session: "sX" }, //  non-string host → dropped (would crash rule.host.toLowerCase())
    { tool: "web_fetch", host: "", session: "sX" }, //   empty host → dropped (would match empty-hostname URLs)
    { tool: "web_fetch", host: "ok.example", session: "sX" }, // valid → kept
  ] }));
  const loaded = loadPermissionRules(proj, "sX");
  assert.equal(loaded.filter((r) => r.tool === "web_fetch").length, 1, "only the valid host row survives");
  assert.equal(loaded.find((r) => r.tool === "web_fetch")?.host, "ok.example");
});

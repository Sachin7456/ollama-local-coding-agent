// Tests the one-time startup preflight check. Zero deps; fetch is injected so no
// real Ollama server is needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { preflight, remotePreflight, formatPreflight, checkMemoryHeadroom } from "../src/cli/preflight.ts";

const GB = 1_000_000_000;
test("A2: checkMemoryHeadroom warns only when models likely won't fit", () => {
  const models = { "small:7b": { approxSizeGB: 4.7 }, "big:30b": { approxSizeGB: 18 } };
  // 7b alone (~5.6 GB needed) fits in 16 GB → no warning
  assert.equal(checkMemoryHeadroom(["small:7b"], models, 16 * GB), null);
  // 7b + 30b (~27 GB needed) does NOT fit in 16 GB → warning
  const warn = checkMemoryHeadroom(["small:7b", "big:30b"], models, 16 * GB);
  assert.ok(warn && /GB/.test(warn), "over-budget returns a warning string");
  // unknown sizes → no guess
  assert.equal(checkMemoryHeadroom(["mystery"], {}, 1 * GB), null);
});

test("A9: a single oversized model warns with SINGULAR wording", () => {
  const warn = checkMemoryHeadroom(["big:30b"], { "big:30b": { approxSizeGB: 18 } }, 16 * GB);
  assert.ok(warn && /the selected model needs/.test(warn)); // singular
  assert.doesNotMatch(warn ?? "", /single-agent mode/); // multi-only advice not shown for one model
});

test("A9: multiple oversized models keep the PLURAL wording", () => {
  const models = { "small:7b": { approxSizeGB: 4.7 }, "big:30b": { approxSizeGB: 18 } };
  const warn = checkMemoryHeadroom(["small:7b", "big:30b"], models, 16 * GB);
  assert.ok(warn && /the selected models need/.test(warn)); // plural
  assert.match(warn ?? "", /single-agent mode|fewer models/);
});

function fakeFetch(models: string[]): typeof fetch {
  return (async () => ({
    ok: true,
    json: async () => ({ models: models.map((name) => ({ name })) }),
  })) as unknown as typeof fetch;
}
const unreachableFetch: typeof fetch = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

const GOOD_NODE = "v22.14.0";

test("passes when Ollama is reachable and all required models are present", async () => {
  const r = await preflight(
    { baseUrl: "http://x", requiredModels: ["qwen2.5-coder:7b"] },
    fakeFetch(["qwen2.5-coder:7b", "qwen3-coder:30b"]),
    GOOD_NODE,
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  assert.equal(formatPreflight(r), "");
});

test("flags a missing model with an 'ollama pull' hint", async () => {
  const r = await preflight(
    { baseUrl: "http://x", requiredModels: ["qwen2.5-coder:7b", "qwen3-coder:30b"] },
    fakeFetch(["qwen2.5-coder:7b"]),
    GOOD_NODE,
  );
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /ollama pull qwen3-coder:30b/);
});

test("flags an unreachable Ollama with install + serve guidance", async () => {
  const r = await preflight(
    { baseUrl: "http://127.0.0.1:11434", requiredModels: ["qwen2.5-coder:7b"] },
    unreachableFetch,
    GOOD_NODE,
  );
  assert.equal(r.ok, false);
  const text = r.problems.join("\n");
  assert.match(text, /not reachable/);
  assert.match(text, /ollama serve/);
  assert.match(text, /ollama\.com\/download/);
});

test("flags an old Node version", async () => {
  const r = await preflight(
    { baseUrl: "http://x", requiredModels: ["qwen2.5-coder:7b"] },
    fakeFetch(["qwen2.5-coder:7b"]),
    "v18.0.0",
  );
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /Node\.js 22\.6\+/);
});

test("formatPreflight renders problems for the CLI", () => {
  const text = formatPreflight({ ok: false, problems: ["thing A", "thing B"], warnings: [] });
  assert.match(text, /can't start/);
  assert.match(text, /thing A/);
  assert.match(text, /thing B/);
});

test("optionalModels: declared-but-not-installed becomes a NON-FATAL warning", async () => {
  const r = await preflight(
    {
      baseUrl: "http://x",
      requiredModels: ["qwen2.5-coder:7b"],
      optionalModels: ["qwen2.5-coder:7b", "deepseek-coder:6.7b"],
    },
    fakeFetch(["qwen2.5-coder:7b"]),
    GOOD_NODE,
  );
  assert.equal(r.ok, true); // warning is non-fatal
  assert.deepEqual(r.problems, []);
  assert.match(r.warnings.join("\n"), /deepseek-coder:6\.7b/);
  assert.doesNotMatch(r.warnings.join("\n"), /qwen2\.5-coder:7b/); // required+installed isn't warned
});

// ---- remotePreflight: the /v1 (compat) startup check for remote-only users ----
const KEY_ENV = "QH_TEST_COMPAT_KEY";
function rtarget(overrides: Record<string, unknown> = {}) {
  return { tag: "cloud:model", name: "cloud/model", baseUrl: "https://api.example.com/v1", ...overrides } as {
    tag: string; name: string; baseUrl: string; apiKeyEnv?: string;
  };
}
const httpErr = (status: number) => async () => { throw Object.assign(new Error(`HTTP ${status}`), { status }); };

test("remotePreflight: reachable + model present → ok, no problems/warnings", async () => {
  const r = await remotePreflight([rtarget()], async () => ["cloud/model", "other/model"], 1000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.warnings, []);
});

test("remotePreflight: reachable but model not listed → ok with a SOFT warning (don't block)", async () => {
  const r = await remotePreflight([rtarget()], async () => ["something/else"], 1000);
  assert.equal(r.ok, true);
  assert.match(r.warnings.join("\n"), /isn't in .*model list/);
});

test("remotePreflight: `x` and `x:latest` are the SAME model (Ollama-backed gateways) → no false warning", async () => {
  // an Ollama-backed /v1 gateway lists "glm-4.7-flash:latest" while the config names "glm-4.7-flash" (and vice versa)
  const bare = await remotePreflight([rtarget({ name: "glm-4.7-flash" })], async () => ["glm-4.7-flash:latest"], 1000);
  assert.deepEqual(bare.warnings, [], "bare config name matches the :latest listing");
  const tagged = await remotePreflight([rtarget({ name: "qwen3-coder:latest" })], async () => ["qwen3-coder"], 1000);
  assert.deepEqual(tagged.warnings, [], ":latest config name matches the bare listing");
  const miss = await remotePreflight([rtarget({ name: "glm-4.7-flash" })], async () => ["other:latest"], 1000);
  assert.match(miss.warnings.join("\n"), /isn't in .*model list/, "a genuinely absent model still warns");
});

test("remotePreflight: an EMPTY list is not 'not found' (a provider may not advertise models)", async () => {
  const r = await remotePreflight([rtarget()], async () => [], 1000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, []);
});

test("remotePreflight: a missing API key is a HARD failure, checked BEFORE any probe", async () => {
  delete process.env[KEY_ENV];
  let probed = false;
  const r = await remotePreflight([rtarget({ apiKeyEnv: KEY_ENV })], async () => { probed = true; return []; }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /Missing API key/);
  assert.match(r.problems.join("\n"), new RegExp(KEY_ENV));
  assert.equal(probed, false, "no point probing an endpoint without its key");
});

test("remotePreflight: a present API key lets the probe actually run", async () => {
  process.env[KEY_ENV] = "sk-test";
  let probed = false;
  try {
    const r = await remotePreflight([rtarget({ apiKeyEnv: KEY_ENV })], async () => { probed = true; return ["cloud/model"]; }, 1000);
    assert.equal(r.ok, true);
    assert.equal(probed, true, "with a key present, the endpoint IS probed");
  } finally {
    delete process.env[KEY_ENV];
  }
});

test("remotePreflight: a 429 (rate-limit) is a SOFT warning — endpoint reachable, don't block", async () => {
  const r = await remotePreflight([rtarget()], httpErr(429), 1000);
  assert.equal(r.ok, true); // reachable → soft, so a rate-limited provider doesn't wrongly block startup
  assert.match(r.warnings.join("\n"), /Couldn't list models.*429/);
});

test("remotePreflight: mixed targets — a bad one blocks while a good one still probes (accumulates across the list)", async () => {
  delete process.env[KEY_ENV];
  let goodProbed = false;
  const targets = [rtarget({ tag: "bad:model", name: "bad/model", apiKeyEnv: KEY_ENV }), rtarget()];
  const r = await remotePreflight(targets, async (t) => { if (t.tag !== "bad:model") goodProbed = true; return ["cloud/model"]; }, 1000);
  assert.equal(r.ok, false); // the missing-key target makes the whole check fail
  assert.match(r.problems.join("\n"), /Missing API key/);
  assert.equal(goodProbed, true, "the loop continues past the bad target and still probes the good one");
});

test("remotePreflight: a 401/403 is a HARD auth failure", async () => {
  const r = await remotePreflight([rtarget()], httpErr(403), 1000);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /Authentication failed.*403/);
});

test("remotePreflight: a non-auth HTTP status (404 no /models) is a SOFT warning — endpoint reachable", async () => {
  const r = await remotePreflight([rtarget()], httpErr(404), 1000);
  assert.equal(r.ok, true);
  assert.match(r.warnings.join("\n"), /Couldn't list models.*404/);
});

test("remotePreflight: a network error (no status) is a HARD 'not reachable' failure", async () => {
  const r = await remotePreflight([rtarget()], async () => { throw new Error("ECONNREFUSED"); }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /not reachable/);
});

test("remotePreflight: a probe TIMEOUT (no .status) is a HARD 'not reachable' failure (unresponsive = block)", async () => {
  // AbortSignal.timeout surfaces a TimeoutError with NO .status → the no-status branch → hard block (by design:
  // a truly unresponsive endpoint should block; the slow-serverless collateral is accepted, DEFERRED 52).
  const r = await remotePreflight([rtarget()], async () => {
    throw Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
  }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /not reachable/);
});

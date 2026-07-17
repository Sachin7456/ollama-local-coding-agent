// Auto-tests: CompatClient (/v1/chat/completions). Zero deps; a local node:http mock /v1 server — no real API,
// no key, instant + safe.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { CompatClient, parseCompatResponse, stripOrphanedToolCalls, extractReasoning, parseSseLine, extractStreamDelta, ToolCallAssembler } from "../src/model/compatClient.ts";

test("extractReasoning: reads reasoning_content / reasoning; empty for models that don't return one", () => {
  assert.equal(extractReasoning({ choices: [{ message: { content: "hi", reasoning_content: "let me think…" } }] }), "let me think…");
  assert.equal(extractReasoning({ choices: [{ message: { content: "hi", reasoning: "pondering" } }] }), "pondering");
  assert.equal(extractReasoning({ choices: [{ message: { content: "hi" } }] }), ""); // non-reasoning model → no-op
  assert.equal(extractReasoning({}), "");
});
import type { ChatMessage } from "../src/model/ollamaClient.ts";

// Make these tests independent of any local .env / models.json: force the BUILTIN registry so resolveModel()
// always finds MODEL, regardless of the developer's file-source config. (No real API / key — all mocked.)
let prevSource: string | undefined;
before(() => {
  prevSource = process.env.QWEN_HARNESS_MODEL_SOURCE;
  process.env.QWEN_HARNESS_MODEL_SOURCE = "builtin";
});
after(() => {
  if (prevSource === undefined) delete process.env.QWEN_HARNESS_MODEL_SOURCE;
  else process.env.QWEN_HARNESS_MODEL_SOURCE = prevSource;
});

function mockServer(
  handler: (body: any, req: http.IncomingMessage) => { status?: number; json?: unknown; text?: string },
): Promise<{ url: string; close: () => Promise<void>; lastBody: () => any; lastUrl: () => string }> {
  let lastBody: any = null;
  let lastUrl = "";
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      lastUrl = req.url ?? "";
      lastBody = data ? JSON.parse(data) : null;
      const out = handler(lastBody, req);
      res.statusCode = out.status ?? 200;
      if (out.text !== undefined) res.end(out.text);
      else {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(out.json ?? {}));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}/v1`, // baseUrl ends in /v1; the client appends /chat/completions
        close: () => new Promise<void>((r) => server.close(() => r())),
        lastBody: () => lastBody,
        lastUrl: () => lastUrl,
      });
    });
  });
}

const FAST = { retry: { maxRetries: 2, initialDelayMs: 1, maxDelayMs: 2, factor: 2, jitterRatio: 0 } };
const MODEL = "qwen2.5-coder:7b"; // a builtin tag so resolveModel() works (its .name is sent as the wire model)

test("parseCompatResponse: text + tool_calls (string args -> object, id kept) + usage", () => {
  const r = parseCompatResponse({
    choices: [
      {
        message: {
          role: "assistant",
          content: "hi",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "grep", arguments: '{"pattern":"x"}' } }],
        },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  assert.equal(r.text, "hi");
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].id, "call_1");
  assert.equal(r.toolCalls[0].function.name, "grep");
  assert.deepEqual(r.toolCalls[0].function.arguments, { pattern: "x" });
  assert.equal(r.usage.totalTokens, 15);
});

test("parseCompatResponse: a malformed string-args tool_call is repaired (Help001)", () => {
  const r = parseCompatResponse({
    choices: [
      {
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{'path':'a.txt',}" } }],
        },
      },
    ],
  });
  assert.equal(r.toolCalls.length, 1);
  assert.deepEqual(r.toolCalls[0].function.arguments, { path: "a.txt" });
});

test("chat() POSTs /v1/chat/completions and parses the reply", async () => {
  const srv = await mockServer(() => ({ json: { choices: [{ message: { content: "pong" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chat({ model: MODEL, messages: [{ role: "user", content: "ping" }] });
    assert.equal(srv.lastUrl(), "/v1/chat/completions");
    assert.equal(srv.lastBody().stream, false);
    assert.equal(typeof srv.lastBody().model, "string");
    assert.equal(r.text, "pong");
  } finally {
    await srv.close();
  }
});

test("mapOut sends assistant tool_calls[].id + tool tool_call_id + stringified args", async () => {
  const srv = await mockServer(() => ({ json: { choices: [{ message: { content: "ok" } }] } }));
  try {
    await new CompatClient(srv.url, undefined, FAST).chat({
      model: MODEL,
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "grep", arguments: { pattern: "y" } } }] },
        { role: "tool", content: "result", tool_name: "grep", tool_call_id: "c1" },
      ],
    });
    const sent = srv.lastBody().messages;
    const asst = sent.find((m: any) => m.role === "assistant");
    assert.equal(asst.tool_calls[0].id, "c1");
    assert.equal(asst.tool_calls[0].type, "function");
    assert.equal(asst.tool_calls[0].function.arguments, JSON.stringify({ pattern: "y" })); // /v1 wants a STRING
    const toolMsg = sent.find((m: any) => m.role === "tool");
    assert.equal(toolMsg.tool_call_id, "c1");
  } finally {
    await srv.close();
  }
});

test("A1 stripOrphanedToolCalls: keeps paired, drops orphan call/result, keeps text", () => {
  const paired: ChatMessage[] = [
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "grep", arguments: {} } }] },
    { role: "tool", content: "r", tool_name: "grep", tool_call_id: "c1" },
  ];
  assert.deepEqual(stripOrphanedToolCalls(paired), paired); // fully paired -> unchanged

  const withText = stripOrphanedToolCalls([
    { role: "assistant", content: "thinking", tool_calls: [{ id: "x", function: { name: "grep", arguments: {} } }] },
  ]);
  assert.equal(withText.length, 1);
  assert.equal(withText[0].tool_calls, undefined); // orphan call dropped, content kept
  assert.equal(withText[0].content, "thinking");

  assert.deepEqual(
    stripOrphanedToolCalls([{ role: "assistant", content: "", tool_calls: [{ id: "x", function: { name: "grep", arguments: {} } }] }]),
    [], // all-orphan + empty content -> message dropped
  );

  const partial = stripOrphanedToolCalls([
    { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "grep", arguments: {} } }, { id: "b", function: { name: "read", arguments: {} } }] },
    { role: "tool", content: "ra", tool_name: "grep", tool_call_id: "a" },
  ]);
  const asst = partial.find((m) => m.role === "assistant");
  assert.equal(asst?.tool_calls?.length, 1);
  assert.equal(asst?.tool_calls?.[0].id, "a"); // keep the paired call, drop the orphan

  assert.deepEqual(
    stripOrphanedToolCalls([{ role: "tool", content: "r", tool_name: "grep", tool_call_id: "ghost" }]),
    [], // orphan result -> dropped
  );
});

test("A1 chat() strips a dangling tool_call so a strict /v1 provider does not 400", async () => {
  // strict mock: 400 if any assistant tool_call has no following tool result (mimics a real /v1 provider)
  const srv = await mockServer((body: any) => {
    const msgs = body?.messages ?? [];
    const resultIds = new Set(msgs.filter((m: any) => m.role === "tool").map((m: any) => m.tool_call_id));
    for (const m of msgs) {
      if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
        for (const c of m.tool_calls) if (!resultIds.has(c.id)) return { status: 400, text: "tool_calls must be followed by tool messages" };
      }
    }
    return { json: { choices: [{ message: { content: "ok" } }] } };
  });
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chat({
      model: MODEL,
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: "I'll grep", tool_calls: [{ id: "orphan", function: { name: "grep", arguments: {} } }] },
        { role: "user", content: "next" },
      ],
    });
    assert.equal(r.text, "ok"); // strip removed the orphan -> no 400
    const sent = srv.lastBody().messages;
    assert.ok(!sent.some((m: any) => m.role === "assistant" && Array.isArray(m.tool_calls))); // orphan tool_calls gone
  } finally {
    await srv.close();
  }
});

test("a missing API key throws a clear error BEFORE any request", async () => {
  delete process.env.NOPE_KEY;
  await assert.rejects(
    () => new CompatClient("http://127.0.0.1:1/v1", "NOPE_KEY", FAST).chat({ model: MODEL, messages: [{ role: "user", content: "x" }] }),
    /Missing API key.*NOPE_KEY/,
  );
});

test("401 -> clear auth error, NOT retried", async () => {
  let calls = 0;
  const srv = await mockServer(() => {
    calls++;
    return { status: 401, text: "bad key" };
  });
  try {
    process.env.T_KEY = "x";
    await assert.rejects(
      () => new CompatClient(srv.url, "T_KEY", FAST).chat({ model: MODEL, messages: [{ role: "user", content: "x" }] }),
      /auth failed.*T_KEY/i,
    );
    assert.equal(calls, 1);
  } finally {
    delete process.env.T_KEY;
    await srv.close();
  }
});

test("5xx -> retried then succeeds", async () => {
  let calls = 0;
  const srv = await mockServer(() => (++calls < 2 ? { status: 503, text: "warming" } : { json: { choices: [{ message: { content: "ok" } }] } }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chat({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    assert.equal(r.text, "ok");
    assert.equal(calls, 2);
  } finally {
    await srv.close();
  }
});

test("a 200 + provider error envelope -> clear hard error, NOT retried", async () => {
  // Some /v1 gateways answer HTTP 200 with {"error":{...}} instead of a completion. Surface it, don't silently
  // treat it as an empty turn.
  let calls = 0;
  const srv = await mockServer(() => {
    calls++;
    return { json: { error: { type: "llm_call_failed", message: "Operation not allowed" } } };
  });
  try {
    await assert.rejects(
      () => new CompatClient(srv.url, undefined, FAST).chat({ model: MODEL, messages: [{ role: "user", content: "x" }] }),
      /provider error.*Operation not allowed/,
    );
    assert.equal(calls, 1); // permanent -> fail fast, no retry
  } finally {
    await srv.close();
  }
});

test("chatStream: a stream with NO usage chunk gets an ESTIMATE (never 0 — 0 would disable ctx% + auto-compaction)", async () => {
  // some /v1 gateways ignore stream_options.include_usage — a hard 0 would freeze the context meter and auto-compaction
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "hello " } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "world" } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}`, // ← no usage field anywhere
    "data: [DONE]",
    "",
  ].join("\n\n");
  const srv = await mockServer(() => ({ text: sse }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "a prompt of some length" }] }, () => {});
    assert.equal(r.text, "hello world");
    assert.ok(r.usage.promptTokens > 0, "prompt tokens estimated, not 0");
    assert.ok(r.usage.evalTokens > 0, "eval tokens estimated, not 0");
    assert.equal(r.usage.evalTokens, Math.ceil("hello world".length / 4)); // ~4 chars/token on the produced text
  } finally {
    await srv.close();
  }
});

test("chatStream: a real usage chunk WINS over the estimate (exact provider numbers kept)", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 7 } })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  const srv = await mockServer(() => ({ text: sse }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, () => {});
    assert.deepEqual(r.usage, { promptTokens: 42, evalTokens: 7, totalTokens: 49 }); // provider numbers, not the estimate
  } finally {
    await srv.close();
  }
});

test("chatStream salvages a non-SSE JSON body WITHOUT a second request (provider ignored stream)", async () => {
  let calls = 0;
  const srv = await mockServer(() => {
    calls++;
    return { json: { choices: [{ message: { content: "hello", tool_calls: [{ id: "c1", type: "function", function: { name: "grep", arguments: "{}" } }] } }] } };
  });
  try {
    const deltas: string[] = [];
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, (c) => deltas.push(c));
    assert.deepEqual(deltas, ["hello"]); // parsed from the buffered body
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].function.name, "grep");
    assert.equal(calls, 1); // salvaged — NOT a second billed request
  } finally {
    await srv.close();
  }
});

test("chatStream: a non-SSE ERROR-envelope body surfaces a clear provider error (not silently salvaged)", async () => {
  const srv = await mockServer(() => ({ json: { error: { type: "x", message: "boom" } } }));
  try {
    await assert.rejects(
      () => new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, () => {}),
      /provider error.*boom/,
    );
  } finally {
    await srv.close();
  }
});

test("listModels parses /v1/models data[].id", async () => {
  const srv = await mockServer(() => ({ json: { data: [{ id: "llama-3.3-70b" }, { id: "gpt-oss-120b" }] } }));
  try {
    const models = await new CompatClient(srv.url, undefined, FAST).listModels();
    assert.deepEqual(models, ["llama-3.3-70b", "gpt-oss-120b"]);
  } finally {
    await srv.close();
  }
});

// ── U2: real SSE streaming ─────────────────────────────────────────────────────────────────────────────────────

/** Build a /v1 SSE body from chunk objects (each a streamed `choices[].delta` chunk), terminated by [DONE]. */
function sse(...chunks: unknown[]): string {
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

test("parseSseLine: data chunk / [DONE] / ignore blank·comment·unparseable", () => {
  assert.deepEqual(parseSseLine('data: {"a":1}'), { kind: "chunk", json: { a: 1 } });
  assert.equal(parseSseLine("data: [DONE]").kind, "done");
  assert.equal(parseSseLine("").kind, "ignore");
  assert.equal(parseSseLine(": keep-alive comment").kind, "ignore");
  assert.equal(parseSseLine("event: message").kind, "ignore");
  assert.equal(parseSseLine("data: {partial").kind, "ignore"); // partial/garbage payload
});

test("extractStreamDelta: reasoning / content / tool_calls / usage", () => {
  const d = extractStreamDelta({
    choices: [{ delta: { reasoning_content: "r", content: "c", tool_calls: [{ index: 0, id: "i", function: { name: "n", arguments: "a" } }] } }],
    usage: { prompt_tokens: 2, completion_tokens: 3 },
  });
  assert.equal(d.reasoning, "r");
  assert.equal(d.content, "c");
  assert.deepEqual(d.toolCalls, [{ index: 0, id: "i", name: "n", args: "a" }]);
  assert.deepEqual(d.usage, { promptTokens: 2, evalTokens: 3 });
  assert.equal(extractStreamDelta({ choices: [{ delta: { reasoning: "x" } }] }).reasoning, "x"); // plain `reasoning` variant
  assert.equal(extractStreamDelta({ choices: [{ delta: {} }] }).content, "");
});

test("ToolCallAssembler: merges split arguments by index into a complete call", () => {
  const asm = new ToolCallAssembler();
  asm.add([{ index: 0, id: "c1", name: "grep", args: '{"pat' }]);
  asm.add([{ index: 0, args: 'tern":"x"}' }]);
  const calls = asm.finalize();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, "c1");
  assert.equal(calls[0].function.name, "grep");
  assert.deepEqual(calls[0].function.arguments, { pattern: "x" });
});

test("chatStream: streams reasoning_content (as <think>) then content; assembles the answer + usage", async () => {
  const body = sse(
    { choices: [{ delta: { reasoning_content: "let me " } }] },
    { choices: [{ delta: { reasoning_content: "think" } }] },
    { choices: [{ delta: { content: "the " } }] },
    { choices: [{ delta: { content: "answer" } }] },
    { choices: [{ delta: {} }], usage: { prompt_tokens: 3, completion_tokens: 4 } },
  );
  const srv = await mockServer(() => ({ text: body }));
  try {
    const deltas: string[] = [];
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "hi" }] }, (c) => deltas.push(c));
    const joined = deltas.join("");
    assert.ok(joined.startsWith("<think>let me think</think>"), `reasoning is wrapped + streamed first: ${joined}`);
    assert.ok(joined.endsWith("the answer"), "content streams after the reasoning closes");
    assert.equal(r.text, "the answer"); // reasoning is NOT part of the answer text
    assert.equal(r.usage.totalTokens, 7);
    assert.equal(srv.lastBody().stream, true); // it really asked for a stream
  } finally {
    await srv.close();
  }
});

test("chatStream: assembles streamed tool_call deltas (id + name + split arguments)", async () => {
  const body = sse(
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read_file", arguments: "" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"x.txt"}' } }] } }] },
  );
  const srv = await mockServer(() => ({ text: body }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "read x" }] }, () => {});
    assert.equal(r.toolCalls.length, 1);
    assert.equal(r.toolCalls[0].id, "call_1");
    assert.equal(r.toolCalls[0].function.name, "read_file");
    assert.deepEqual(r.toolCalls[0].function.arguments, { path: "x.txt" });
  } finally {
    await srv.close();
  }
});

test("chatStream: flushes a trailing SSE event with no newline and no [DONE] (last usage not dropped)", async () => {
  // final `usage` event has NO trailing newline and there is NO [DONE] — the trailing-line flush must still parse it
  const body =
    "data: " + JSON.stringify({ choices: [{ delta: { content: "Hi" } }] }) + "\n\n" + "data: " + JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  const srv = await mockServer(() => ({ text: body }));
  try {
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, () => {});
    assert.equal(r.text, "Hi");
    assert.equal(r.usage.totalTokens, 15); // the trailing (newline-less) usage event was flushed, not dropped
  } finally {
    await srv.close();
  }
});

test("chatStream: a reasoning-only stream still closes </think> (no following content chunk)", async () => {
  const srv = await mockServer(() => ({ text: sse({ choices: [{ delta: { reasoning_content: "thinking hard" } }] }) }));
  try {
    const deltas: string[] = [];
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, (c) => deltas.push(c));
    assert.equal(deltas.join(""), "<think>thinking hard</think>"); // closed on end even with no content
    assert.equal(r.text, "");
  } finally {
    await srv.close();
  }
});

test("chatStream: the non-streaming fallback also emits reasoning_content as <think>", async () => {
  const srv = await mockServer(() => ({ json: { choices: [{ message: { content: "answer", reasoning_content: "pondered" } }] } }));
  try {
    const deltas: string[] = [];
    const r = await new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }] }, (c) => deltas.push(c));
    assert.deepEqual(deltas, ["<think>pondered</think>", "answer"]);
    assert.equal(r.text, "answer");
  } finally {
    await srv.close();
  }
});

test("ToolCallAssembler: sorts multiple indices; a second call's args don't corrupt the first", () => {
  const asm = new ToolCallAssembler();
  asm.add([
    { index: 1, id: "b", name: "write_file", args: '{"path":' },
    { index: 0, id: "a", name: "read_file", args: '{"path":"x"}' },
  ]);
  asm.add([{ index: 1, args: '"y"}' }]);
  const calls = asm.finalize();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].function.name, "read_file"); // index 0 comes first (sorted)
  assert.deepEqual(calls[0].function.arguments, { path: "x" });
  assert.equal(calls[1].function.name, "write_file");
  assert.deepEqual(calls[1].function.arguments, { path: "y" });
});

test("ToolCallAssembler: a delta with NO index continues the current call (non-conformant providers)", () => {
  const asm = new ToolCallAssembler();
  asm.add([{ index: 0, id: "a", name: "read_file", args: '{"pa' }]);
  asm.add([{ args: 'th":"x.txt"}' }]); // no index → continues index 0, NOT routed to a phantom call
  const calls = asm.finalize();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].function.arguments, { path: "x.txt" });
});

test("chatStream: a pre-aborted signal propagates (does NOT fall back to a 2nd request)", async () => {
  const srv = await mockServer(() => ({ text: sse({ choices: [{ delta: { content: "no" } }] }) }));
  try {
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() =>
      new CompatClient(srv.url, undefined, FAST).chatStream({ model: MODEL, messages: [{ role: "user", content: "x" }], signal: ac.signal }, () => {}),
    );
  } finally {
    await srv.close();
  }
});

// CompatClient — talks to any provider that exposes the standard /v1/chat/completions API (Groq, Cerebras,
// OpenRouter, vLLM, llama.cpp, LM Studio, ...). Implements the SAME ModelClient surface as OllamaClient, so the
// agent loop / orchestrator are provider-agnostic. Zero-dep (global fetch + JSON), shares retry.ts.
//
// chatStream() does REAL token-level SSE streaming (`stream:true`): it parses `data: {…}` events, emits
// `reasoning_content` (re-wrapped as inline `<think>`) then `content` deltas live, and assembles streamed tool_call
// deltas by index. If the provider errors on `stream` (or answers non-SSE), it falls back to a single non-streaming
// call so a turn still completes. The conversation history is provider-neutral (ChatMessage), so a /model switch
// between this and Ollama mid-session keeps progress.

import { randomUUID } from "node:crypto";
import { resolveModel } from "./config.ts";
import { type RetryConfig, RETRY_DEFAULTS, retryWithBackoff, idleWatchdog } from "./retry.ts";
import type { ModelClient } from "./modelClient.ts";
import type { ChatMessage, ChatOptions, ChatResult, ToolCall } from "./ollamaClient.ts";
import { looseParseObject } from "./jsonRepair.ts";

/** Map our neutral ChatMessage to the /v1 wire shape (assistant tool_calls + tool tool_call_id are required). */
function toWireMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
    return {
      role: "assistant",
      content: m.content ?? "",
      tool_calls: m.tool_calls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.function.name, arguments: JSON.stringify(tc.function.arguments ?? {}) },
      })),
    };
  }
  if (m.role === "tool") {
    return { role: "tool", tool_call_id: m.tool_call_id ?? "", content: m.content };
  }
  return { role: m.role, content: m.content };
}

/**
 * A1: drop dangling tool plumbing before a /v1 request. /v1 providers 400 unless every assistant tool_call is
 * followed by a matching tool result and every tool result has a preceding call. A loop-guard stop (or a crash
 * between recording the call and its result) leaves an orphan that survives in the in-memory history and the
 * persisted transcript, breaking the next message / a --resume. We keep a tool_call ONLY if its result exists and
 * a tool result ONLY if its call exists (symmetric, so we never create a new orphan). Ollama is lenient (keys by
 * tool_name) so its client never calls this. Pure: returns a new array, reusing refs of unchanged messages.
 */
export function stripOrphanedToolCalls(messages: ChatMessage[]): ChatMessage[] {
  const callIds = new Set<string>();
  const resultIds = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant" && m.tool_calls) for (const c of m.tool_calls) callIds.add(c.id);
    else if (m.role === "tool" && m.tool_call_id) resultIds.add(m.tool_call_id);
  }
  const paired = (id?: string): boolean => !!id && callIds.has(id) && resultIds.has(id);
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
      const kept = m.tool_calls.filter((c) => paired(c.id));
      if (kept.length === m.tool_calls.length) out.push(m); // fully paired: reuse ref
      else if (kept.length > 0) out.push({ ...m, tool_calls: kept }); // partial: keep the paired calls
      else if (m.content.trim()) out.push({ ...m, tool_calls: undefined }); // all-orphan: keep as plain text
      // all-orphan + empty content: drop the message entirely
    } else if (m.role === "tool") {
      if (paired(m.tool_call_id)) out.push(m); // orphan result: drop
    } else {
      out.push(m);
    }
  }
  return out;
}

/** Parse one /v1 tool_call entry (arguments arrive as a JSON STRING). null if it has no usable name. */
function fromWireToolCall(tc: unknown): ToolCall | null {
  const o = (tc ?? {}) as Record<string, unknown>;
  const fn = (o.function ?? {}) as Record<string, unknown>;
  const name = typeof fn.name === "string" && fn.name.trim() ? fn.name : "";
  if (!name) return null;
  let args: Record<string, unknown> = {};
  const rawArgs = fn.arguments;
  if (typeof rawArgs === "string") {
    const parsed = looseParseObject(rawArgs); // /v1 sends arguments as a string; repair near-miss JSON, else leave {}
    if (parsed) args = parsed;
  } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    args = rawArgs as Record<string, unknown>;
  }
  const id = typeof o.id === "string" && o.id ? o.id : randomUUID();
  return { id, function: { name, arguments: args } };
}

/** Pull a reasoning model's separate reasoning text from a /v1 response (deepseek `reasoning_content`, or a plain
 *  `reasoning` field). Empty string when the provider/model doesn't return one — so callers no-op automatically. */
export function extractReasoning(json: unknown): string {
  const j = (json ?? {}) as Record<string, unknown>;
  const choice = (Array.isArray(j.choices) ? j.choices[0] : {}) as Record<string, unknown>;
  const msg = (choice?.message ?? {}) as Record<string, unknown>;
  const r = msg.reasoning_content ?? msg.reasoning;
  return typeof r === "string" ? r : "";
}

/** Parse a /v1 non-streaming chat response into our typed ChatResult. Pure → unit-testable. */
export function parseCompatResponse(json: unknown): ChatResult {
  const j = (json ?? {}) as Record<string, unknown>;
  const choice = (Array.isArray(j.choices) ? j.choices[0] : {}) as Record<string, unknown>;
  const msg = (choice?.message ?? {}) as Record<string, unknown>;
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls: ToolCall[] = rawCalls.map(fromWireToolCall).filter((c): c is ToolCall => c !== null);
  const usage = (j.usage ?? {}) as Record<string, unknown>;
  const promptTokens = Number(usage.prompt_tokens ?? 0);
  const evalTokens = Number(usage.completion_tokens ?? 0);
  return {
    text: typeof msg.content === "string" ? msg.content : "",
    toolCalls,
    usage: { promptTokens, evalTokens, totalTokens: promptTokens + evalTokens },
    raw: json,
  };
}

// ── SSE streaming helpers (pure → unit-testable) ──────────────────────────────────────────────────────────────

/** Parse one line of a /v1 SSE stream: `data: [DONE]` → done; `data: {json}` → the chunk; anything else (blank,
 *  `: comment`, `event:` field, or an unparseable/partial payload) → ignore. Callers buffer partial lines. */
export function parseSseLine(line: string): { kind: "done" | "chunk" | "ignore"; json?: unknown } {
  const t = line.trim();
  if (!t.startsWith("data:")) return { kind: "ignore" };
  const payload = t.slice(5).trim();
  if (payload === "[DONE]") return { kind: "done" };
  if (!payload) return { kind: "ignore" };
  try {
    return { kind: "chunk", json: JSON.parse(payload) };
  } catch {
    return { kind: "ignore" };
  }
}

export interface StreamToolDelta {
  index?: number; // absent on a non-conformant provider's continuation delta → treat as "same call as before"
  id?: string;
  name?: string;
  args?: string; // a fragment of the JSON arguments string (accumulated across deltas)
}

/** Extract the streamable bits from one /v1 stream chunk's `choices[0].delta` (+ any trailing `usage`). Pure. */
export function extractStreamDelta(chunk: unknown): {
  reasoning: string;
  content: string;
  toolCalls: StreamToolDelta[];
  usage?: { promptTokens: number; evalTokens: number };
} {
  const j = (chunk ?? {}) as Record<string, unknown>;
  const choice = (Array.isArray(j.choices) ? j.choices[0] : {}) as Record<string, unknown>;
  const delta = (choice?.delta ?? {}) as Record<string, unknown>;
  const reasoning =
    typeof delta.reasoning_content === "string" ? delta.reasoning_content : typeof delta.reasoning === "string" ? delta.reasoning : "";
  const content = typeof delta.content === "string" ? delta.content : "";
  const toolCalls: StreamToolDelta[] = [];
  if (Array.isArray(delta.tool_calls)) {
    for (const tc of delta.tool_calls) {
      const o = (tc ?? {}) as Record<string, unknown>;
      const fn = (o.function ?? {}) as Record<string, unknown>;
      toolCalls.push({
        index: typeof o.index === "number" ? o.index : undefined,
        id: typeof o.id === "string" && o.id ? o.id : undefined,
        name: typeof fn.name === "string" && fn.name ? fn.name : undefined,
        args: typeof fn.arguments === "string" ? fn.arguments : undefined,
      });
    }
  }
  let usage: { promptTokens: number; evalTokens: number } | undefined;
  if (j.usage && typeof j.usage === "object") {
    const u = j.usage as Record<string, unknown>;
    usage = { promptTokens: Number(u.prompt_tokens ?? 0), evalTokens: Number(u.completion_tokens ?? 0) };
  }
  return { reasoning, content, toolCalls, usage };
}

/** Accumulate streamed tool_call deltas (keyed by index) into complete calls, then materialize typed ToolCalls. */
export class ToolCallAssembler {
  private byIndex = new Map<number, { id?: string; name: string; args: string }>();
  private lastIndex = 0; // a delta with no explicit index continues the CURRENT call, not index 0 (avoids arg corruption)
  add(deltas: StreamToolDelta[]): void {
    for (const d of deltas) {
      const idx = typeof d.index === "number" ? d.index : this.lastIndex;
      this.lastIndex = idx;
      const cur = this.byIndex.get(idx) ?? { name: "", args: "" };
      if (d.id) cur.id = d.id;
      if (d.name) cur.name = d.name;
      if (d.args) cur.args += d.args;
      this.byIndex.set(idx, cur);
    }
  }
  finalize(): ToolCall[] {
    return [...this.byIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => fromWireToolCall({ id: c.id, function: { name: c.name, arguments: c.args } }))
      .filter((c): c is ToolCall => c !== null);
  }
}

export class CompatClient implements ModelClient {
  private baseUrl: string;
  private apiKeyEnv?: string;
  private retry: RetryConfig;

  constructor(baseUrl: string, apiKeyEnv?: string, opts?: { retry?: Partial<RetryConfig> }) {
    this.baseUrl = baseUrl.replace(/\/+$/, ""); // baseUrl already ends in /v1 → we append /chat/completions
    this.apiKeyEnv = apiKeyEnv;
    this.retry = { ...RETRY_DEFAULTS, ...(opts?.retry ?? {}) };
  }

  /** Bearer header from the named env var. Throws a CLEAR error (before any request) if the key is missing. */
  private authHeader(): Record<string, string> {
    if (!this.apiKeyEnv) return {};
    const key = process.env[this.apiKeyEnv];
    if (!key) throw new Error(`Missing API key: set ${this.apiKeyEnv} (in .env) for ${this.baseUrl}.`);
    return { authorization: `Bearer ${key}` };
  }

  /** Per-attempt signal: the user signal, optionally combined with a fresh per-request timeout. */
  private attemptSignal(opts: ChatOptions): AbortSignal | undefined {
    if (!opts.timeoutMs || opts.timeoutMs <= 0) return opts.signal;
    const signals = [opts.signal, AbortSignal.timeout(opts.timeoutMs)].filter(Boolean) as AbortSignal[];
    return AbortSignal.any(signals);
  }

  async chat(opts: ChatOptions): Promise<ChatResult> {
    const cfg = resolveModel(opts.model);
    const headers = { "content-type": "application/json", ...this.authHeader() }; // throws early if key missing
    const body: Record<string, unknown> = {
      model: cfg.name,
      messages: stripOrphanedToolCalls(opts.messages).map(toWireMessage), // A1: never send an orphaned tool_call/result to /v1
      stream: false,
      temperature: cfg.sampling.temperature,
      top_p: cfg.sampling.top_p,
    };
    if (opts.tools && opts.tools.length > 0) body.tools = opts.tools; // our ToolDef already matches the /v1 shape
    return retryWithBackoff(
      async () => {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: this.attemptSignal(opts),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          const where = this.apiKeyEnv ? ` (check ${this.apiKeyEnv})` : "";
          const msg =
            res.status === 401 || res.status === 403
              ? `compat auth failed: ${res.status}${where}. ${detail}`.trim()
              : `compat /chat/completions failed: ${res.status} ${res.statusText} ${detail}`.trim();
          throw Object.assign(new Error(msg), { status: res.status });
        }
        // Some /v1 gateways answer HTTP 200 with an error ENVELOPE ({"error":{...}}) instead of a completion.
        // Without this, parseCompatResponse would read it as empty text + no tool_calls and the agent loop would
        // silently idle-nudge. Surface it as a clear, fail-fast error (shouldRetry → false for a plain Error).
        const json: unknown = await res.json();
        const provErr = json && typeof json === "object" ? (json as Record<string, unknown>).error : undefined;
        if (provErr) {
          const m =
            provErr && typeof provErr === "object" && typeof (provErr as Record<string, unknown>).message === "string"
              ? ((provErr as Record<string, unknown>).message as string)
              : JSON.stringify(provErr);
          throw new Error(`compat /chat/completions returned a provider error: ${m}`);
        }
        return parseCompatResponse(json);
      },
      opts.signal,
      this.retry,
    );
  }

  async chatStream(opts: ChatOptions, onDelta: (chunk: string) => void): Promise<ChatResult> {
    const cfg = resolveModel(opts.model);
    const headers = { "content-type": "application/json", ...this.authHeader() }; // throws early if key missing
    const body: Record<string, unknown> = {
      model: cfg.name,
      messages: stripOrphanedToolCalls(opts.messages).map(toWireMessage),
      stream: true,
      stream_options: { include_usage: true }, // ask for a final usage-only chunk (ignored if the provider can't)
      temperature: cfg.sampling.temperature,
      top_p: cfg.sampling.top_p,
    };
    if (opts.tools && opts.tools.length > 0) body.tools = opts.tools;

    // Retry only the CONNECT (fetch + res.ok). The stream is read OUTSIDE retry — a mid-stream error is NOT retried
    // (it would re-emit already-delivered deltas). `timeoutMs` is an IDLE/STALL guard reset per chunk via wd.kick()
    // (matching OllamaClient — a healthy long stream completes, a wedged socket aborts), NOT a total deadline. On a
    // connect error / a provider that rejects `stream`, fall back to non-streaming; a user abort propagates instead.
    const idleMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 0;
    let res: Response;
    let wd: ReturnType<typeof idleWatchdog>;
    try {
      const out = await retryWithBackoff(
        async () => {
          const w = idleWatchdog(idleMs, opts.signal); // fresh per attempt (fresh connect timeout window)
          try {
            const r = await fetch(`${this.baseUrl}/chat/completions`, {
              method: "POST",
              headers,
              body: JSON.stringify(body),
              signal: w.signal,
            });
            if (!r.ok) {
              const detail = await r.text().catch(() => "");
              throw Object.assign(new Error(`compat /chat/completions (stream) failed: ${r.status} ${r.statusText} ${detail}`.trim()), { status: r.status });
            }
            return { res: r, wd: w };
          } catch (err) {
            w.clear(); // failed attempt: stop its timer before any retry
            throw err;
          }
        },
        opts.signal,
        this.retry,
      );
      res = out.res;
      wd = out.wd;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      return this.nonStreamingFallback(opts, onDelta);
    }
    if (!res.body) {
      wd.clear();
      return this.nonStreamingFallback(opts, onDelta);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let reasoningOpen = false; // a reasoning model streams reasoning_content in a SEPARATE field — re-wrap as <think>
    let sawDelta = false; // if the "stream" yields nothing parseable, the provider ignored stream:true → fall back
    const asm = new ToolCallAssembler();
    let promptTokens = 0;
    let evalTokens = 0;
    let lastRaw: unknown = null;
    let streamDone = false;

    // Process one SSE line. Extracted so the trailing (newline-less) final line can be flushed the same way.
    const processLine = (line: string): void => {
      const parsed = parseSseLine(line);
      if (parsed.kind === "done") {
        streamDone = true;
        return;
      }
      if (parsed.kind !== "chunk") return;
      sawDelta = true;
      lastRaw = parsed.json;
      const d = extractStreamDelta(parsed.json);
      if (d.reasoning) {
        if (!reasoningOpen) {
          onDelta("<think>");
          reasoningOpen = true;
        }
        onDelta(d.reasoning); // display-only — NOT added to `text` (the final answer)
      }
      if (d.content) {
        if (reasoningOpen) {
          onDelta("</think>");
          reasoningOpen = false;
        }
        text += d.content;
        onDelta(d.content);
      }
      if (d.toolCalls.length) asm.add(d.toolCalls);
      if (d.usage) {
        promptTokens = d.usage.promptTokens;
        evalTokens = d.usage.evalTokens;
      }
    };

    wd.kick(); // give the first chunk a full idle window (connect + prompt-eval latency before the first token)
    try {
      while (!streamDone) {
        const { done, value } = await reader.read();
        if (done) break;
        wd.kick(); // chunk arrived → reset the idle deadline (stall guard, not a total deadline)
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          processLine(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          if (streamDone) break;
        }
      }
      if (!streamDone && buffer.trim()) processLine(buffer); // flush a trailing event with no newline (Ollama parity)
    } finally {
      wd.clear();
      try {
        await reader.cancel();
      } catch {
        /* stream already closed */
      }
      if (reasoningOpen) onDelta("</think>"); // close a dangling think block on normal end OR error/abort
    }
    if (!sawDelta) {
      // 200 but non-SSE body → the provider ignored stream:true and returned a full JSON completion. Salvage it from
      // the buffered bytes (NO second billed request); only garbage / an error envelope falls through to a fresh call.
      return this.salvageBufferedJson(buffer, onDelta) ?? (await this.nonStreamingFallback(opts, onDelta));
    }
    if (promptTokens === 0 && evalTokens === 0) {
      // The provider never sent a usage chunk (some /v1 gateways ignore stream_options.include_usage). Zero would be
      // WORSE than an estimate: usedTokens drives the ctx% meter AND auto-compaction — a hard 0 means compaction never
      // fires and a long chat silently overflows the window. Estimate at ~4 chars/token (same heuristic as the
      // compaction sizer) — deliberately approximate; real provider usage always wins when present.
      promptTokens = Math.ceil(JSON.stringify(opts.messages ?? []).length / 4);
      evalTokens = Math.ceil(text.length / 4);
    }
    return {
      text,
      toolCalls: asm.finalize(),
      usage: { promptTokens, evalTokens, totalTokens: promptTokens + evalTokens },
      raw: lastRaw,
    };
  }

  /** A provider that ignored `stream:true` returns a full JSON completion as the body. Parse it from the buffered
   *  bytes so we DON'T pay for a second request. Returns null (→ non-streaming fallback) for garbage or an error
   *  envelope (the fallback's `chat()` surfaces the provider error cleanly). Pure aside from the onDelta emits. */
  private salvageBufferedJson(buffer: string, onDelta: (chunk: string) => void): ChatResult | null {
    const body = buffer.trim();
    if (!body.startsWith("{")) return null;
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return null;
    }
    const j = json as Record<string, unknown>;
    if (j.error || !Array.isArray(j.choices)) return null; // error envelope / not a completion → let the fallback surface it
    const result = parseCompatResponse(json);
    const reasoning = extractReasoning(json);
    if (reasoning) onDelta(`<think>${reasoning}</think>`);
    if (result.text) onDelta(result.text);
    return result;
  }

  /** Non-streaming path: one call, emit reasoning + text once. Used as the streaming fallback (unsupported / non-SSE). */
  private async nonStreamingFallback(opts: ChatOptions, onDelta: (chunk: string) => void): Promise<ChatResult> {
    const result = await this.chat(opts);
    const reasoning = extractReasoning(result.raw); // deepseek reasoning_content — re-wrapped as inline <think>
    if (reasoning) onDelta(`<think>${reasoning}</think>`);
    if (result.text) onDelta(result.text);
    return result;
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    const headers = this.authHeader();
    return retryWithBackoff(
      async () => {
        const res = await fetch(`${this.baseUrl}/models`, { headers, signal });
        if (!res.ok) throw Object.assign(new Error(`compat /models failed: ${res.status}`), { status: res.status });
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        return Array.isArray(json.data) ? json.data.map((m) => m.id ?? "").filter((s) => s.length > 0) : [];
      },
      signal,
      this.retry,
    );
  }
}

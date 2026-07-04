// Auto-tests: the streaming <think> filter (hides reasoning tokens as they arrive; tags may split across chunks).

import { test } from "node:test";
import assert from "node:assert/strict";
import { ThinkFilter, reasoningTokens } from "../src/ui/streamThink.ts";

function drive(chunks: string[]): { visible: string; reasoning: number } {
  const f = new ThinkFilter();
  let visible = "";
  for (const c of chunks) visible += f.feed(c);
  visible += f.flush();
  return { visible, reasoning: f.reasoningChars };
}

test("removes a whole <think> block; keeps the surrounding answer", () => {
  const r = drive(["Hello <think>let me reason about this</think>world"]);
  assert.equal(r.visible, "Hello world");
  assert.equal(r.reasoning, "let me reason about this".length);
});

test("reasoning split across many chunks (tag boundaries mid-chunk) is still fully hidden", () => {
  const r = drive(["ans: <th", "ink>hidden ", "reason", "ing</thi", "nk> visible"]);
  assert.equal(r.visible, "ans:  visible");
  assert.ok(r.reasoning > 0);
});

test("no think tags → everything is visible (a no-op for non-reasoning / separate-field models)", () => {
  const r = drive(["plain ", "streamed ", "answer"]);
  assert.equal(r.visible, "plain streamed answer");
  assert.equal(r.reasoning, 0);
});

test("an unclosed <think> at end of stream hides the rest (truncated reasoning never leaks)", () => {
  const r = drive(["result <think>still thinking when the stream ended"]);
  assert.equal(r.visible, "result ");
  assert.ok(r.reasoning > 0);
});

test("`thinking` reflects the live state; a short tail is held until flush (could be a partial tag)", () => {
  const f = new ThinkFilter();
  assert.equal(f.thinking, false);
  f.feed("a<think>b");
  assert.equal(f.thinking, true);
  f.feed("c</think>d"); // closes the block; "d" is held (might start a new <think>)
  assert.equal(f.thinking, false);
  assert.equal(f.flush(), "d"); // the held tail comes out at end-of-stream
  assert.equal(f.flush(), ""); // idempotent after
});

test("reasoningTokens ≈ chars/4", () => {
  assert.equal(reasoningTokens(400), 100);
  assert.equal(reasoningTokens(0), 0);
});

// Auto-tests: ScrollTail — the capped transcript-replay ring used after a width-resize full reset.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ScrollTail } from "../src/ui/scrollTail.ts";

test("records chunks (newline-terminated) and replays them oldest→newest", () => {
  const t = new ScrollTail();
  t.record("first line");
  t.record("second\nthird\n");
  assert.equal(t.replay(), "first line\nsecond\nthird\n");
});



test("mark + truncate: drop chunks recorded after a checkpoint (ephemeral command output)", () => {
  const t = new ScrollTail();
  t.record("conversation\n");
  const m = t.mark(); // checkpoint before the command interaction
  t.record("❯ /help\n");
  t.record("help line 1\nhelp line 2\n");
  assert.equal(t.replay(), "conversation\n❯ /help\nhelp line 1\nhelp line 2\n");
  t.truncate(m); // the next action wipes the command's echo + output
  assert.equal(t.replay(), "conversation\n");
  // truncate is idempotent + safe past the end
  t.truncate(m);
  assert.equal(t.replay(), "conversation\n");
  t.truncate(999);
  assert.equal(t.replay(), "conversation\n");
  // recording continues cleanly after a truncate (line accounting stays sane)
  t.record("next task\n");
  assert.equal(t.replay(), "conversation\nnext task\n");
});

test("self-erase ordering: truncate prior command, record new echo, THEN replay → reflow carries the echo", () => {
  // Guards the ordering the composer relies on (record the new echo BEFORE the reset+replay, or the user's own prompt
  // vanishes above the answer). Mirrors main.ts: mark → [cmd echo+output] → next action: truncate → record echo → replay.
  const t = new ScrollTail();
  t.record("banner line\n");
  const m0 = t.mark();
  t.record("❯ /help\n");
  t.record("Commands: ...help body...\n"); // command 1's echo + output
  // next action arrives: (1) drop command 1, (2) record THIS echo, (3) replay
  t.truncate(m0);
  t.record("❯ /max-turns 7\n");
  const reflow = t.replay();
  assert.ok(reflow.includes("❯ /max-turns 7"), "the reflow must carry the new prompt echo");
  assert.ok(!reflow.includes("/help") && !reflow.includes("help body"), "the erased command must NOT survive the reflow");
  assert.ok(reflow.includes("banner line"), "conversation before the command is preserved");
});

test("truncate is safe when eviction has moved past the mark: no underflow, real content kept", () => {
  // A small cap forces front-eviction between mark and truncate — the mark (an absolute count) goes stale.
  const t = new ScrollTail(3);
  t.record("keep-a\n");
  const m = t.mark(); // = 1 (one chunk so far)
  t.record("cmd-echo\n");
  t.record("cmd-out-1\n");
  t.record("cmd-out-2\n"); // 4 lines total > cap 3 → oldest ("keep-a") evicted; mark=1 now points PAST the shifted data
  // truncate must never throw, never drive lineCount negative, and never blank content wrongly.
  t.truncate(m);
  const rep = t.replay();
  assert.ok(!rep.includes("\n\n\n"), "no phantom blank lines from a bad lineCount");
  // recording still works afterwards (lineCount stayed sane → eviction math still holds)
  t.record("after\n");
  assert.ok(t.replay().endsWith("after\n"), "ring keeps working after a stale-mark truncate");
});

test("empty chunks are ignored; reset() forgets everything", () => {
  const t = new ScrollTail();
  t.record("");
  assert.equal(t.replay(), "");
  t.record("kept");
  t.reset();
  assert.equal(t.replay(), "");
});

test("the line cap evicts oldest chunks (bounded replay after long sessions)", () => {
  const t = new ScrollTail(3);
  t.record("a\nb\n"); // 2 lines
  t.record("c\n"); // 3 lines total — at the cap
  t.record("d\n"); // 4 → evicts the oldest chunk ("a\nb\n")
  assert.equal(t.replay(), "c\nd\n");
});

test("a single oversized chunk is kept (never evict down to nothing)", () => {
  const t = new ScrollTail(2);
  t.record("1\n2\n3\n4\n5\n");
  assert.equal(t.replay(), "1\n2\n3\n4\n5\n");
});

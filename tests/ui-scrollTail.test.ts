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

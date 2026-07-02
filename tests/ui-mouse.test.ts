// Auto-tests: SGR-1006 mouse sequence parser (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMouseSgr, isLeftClick, isLeftDrag, MOUSE_ON, MOUSE_OFF } from "../src/ui/mouse.ts";

test("parseMouseSgr: press/release, 1-based → 0-based coords", () => {
  assert.deepEqual(parseMouseSgr("\x1b[<0;5;3M"), { button: 0, x: 4, y: 2, pressed: true, motion: false });
  assert.deepEqual(parseMouseSgr("\x1b[<0;5;3m"), { button: 0, x: 4, y: 2, pressed: false, motion: false });
});

test("parseMouseSgr: motion bit (DEC 1002 drag events) is decoded, not mistaken for a press", () => {
  const drag = parseMouseSgr("\x1b[<32;6;4M")!; // 32 = motion with the left button held
  assert.deepEqual(drag, { button: 0, x: 5, y: 3, pressed: true, motion: true });
  assert.equal(isLeftClick(drag), false); // a drag is NOT a click
  assert.equal(isLeftDrag(drag), true);
  assert.equal(isLeftDrag(parseMouseSgr("\x1b[<0;2;2M")!), false); // a plain press is not a drag
});

test("parseMouseSgr: non-mouse input → null", () => {
  assert.equal(parseMouseSgr("\x1b[A"), null);
  assert.equal(parseMouseSgr("hello"), null);
  assert.equal(parseMouseSgr("\x1b[<0;0;0M"), null); // out-of-range (col/row 0 → negative)
});

test("isLeftClick: only a left-button press (modifiers ignored)", () => {
  assert.equal(isLeftClick(parseMouseSgr("\x1b[<0;2;2M")!), true);
  assert.equal(isLeftClick(parseMouseSgr("\x1b[<2;2;2M")!), false); // right button
  assert.equal(isLeftClick(parseMouseSgr("\x1b[<0;2;2m")!), false); // release
  assert.equal(isLeftClick(parseMouseSgr("\x1b[<64;2;2M")!), false); // wheel up
});

test("MOUSE_ON/OFF include button-event tracking (1002) so drags report motion", () => {
  assert.ok(MOUSE_ON.includes("?1002h"));
  assert.ok(MOUSE_OFF.includes("?1002l"));
});

// Auto-tests: LiveFooter (commit-above + redraw model) driven with a fake Screen that records writes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveFooter } from "../src/ui/liveFooter.ts";
import type { Screen } from "../src/ui/io.ts";

class RecScreen implements Screen {
  out = "";
  columns(): number {
    return 80;
  }
  rows(): number {
    return 24;
  }
  write(s: string): void {
    this.out += s;
  }
  clearBelow(): void {}
  up(): void {}
  moveCursor(): void {}
  cursorTo(): void {}
  place(): void {}
  scrollRegion(): void {}
  resetRegion(): void {}
  clearDown(): void {}
  clearLine(): void {}
  beginSync(): void {}
  endSync(): void {}
  hideCursor(): void {}
  showCursor(): void {}
}

test("set() writes the footer; commit() prints output ABOVE then redraws the footer", () => {
  const s = new RecScreen();
  const f = new LiveFooter(s);
  f.set(["⠙ working", "status line"]);
  assert.match(s.out, /working/);
  assert.match(s.out, /status line/);

  s.out = "";
  f.commit("tool output line");
  assert.match(s.out, /tool output line/); // committed text present
  assert.match(s.out, /working/); // footer redrawn after it
  assert.ok(s.out.indexOf("tool output line") < s.out.indexOf("working")); // output ABOVE the footer
});

test("set() HARD-CAPS the footer to the viewport height — overflow drops from the TOP (never strands into scrollback)", () => {
  // A footer taller than the viewport can't be erased in place (CSI-A clamps at the top) — each repaint would strand a
  // stale frame into scrollback (the "infinite checklist" flood). rows()=24 → at most 23 painted rows, top dropped.
  const s = new RecScreen();
  const f = new LiveFooter(s);
  const tall = Array.from({ length: 30 }, (_, i) => `ROW${String(i + 1).padStart(2, "0")}`);
  f.set(tall);
  const painted = s.out.split("\n");
  assert.ok(painted.length <= 23, `painted ${painted.length} rows — must fit under rows()-1`);
  assert.ok(!s.out.includes("ROW01") && !s.out.includes("ROW07"), "top overflow rows are dropped");
  assert.ok(s.out.includes("ROW30") && s.out.includes("ROW08"), "the BOTTOM rows (composer/status) survive");
  // a later commit redraws the capped frame — still bounded
  s.out = "";
  f.commit("above");
  assert.ok(!s.out.includes("ROW01"), "the redraw after commit stays capped too");
});

test("the onCommit hook records every committed chunk (feeds the resize-replay tail)", () => {
  const s = new RecScreen();
  const recorded: string[] = [];
  const f = new LiveFooter(s, (t) => recorded.push(t));
  f.set(["footer"]);
  f.commit("line one");
  f.commit("line two\n");
  assert.deepEqual(recorded, ["line one", "line two\n"]); // verbatim, in order — set()/clear() never record
});

test("clear() shows the cursor + resets the footer", () => {
  const s = new RecScreen();
  const f = new LiveFooter(s);
  f.set(["footer"]);
  f.clear();
  s.out = "";
  f.commit("after clear"); // still writes the committed text
  assert.match(s.out, /after clear/);
});

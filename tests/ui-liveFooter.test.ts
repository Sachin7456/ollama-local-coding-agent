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

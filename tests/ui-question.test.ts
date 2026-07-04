// Auto-tests: the ask_user question UI, driven headlessly via fake KeySource/Screen (DIP). The pure answer
// assembly is checked directly; the interactive single/multi/custom flows are driven through fakes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleAnswer, runQuestion } from "../src/ui/question.ts";
import type { Key, KeySource, Screen } from "../src/ui/io.ts";
import { themeFor } from "../src/ui/theme.ts";

test("assembleAnswer: joins selected labels + a custom answer, trims + drops blanks", () => {
  assert.equal(assembleAnswer(["A", "B"], ""), "A, B");
  assert.equal(assembleAnswer(["A"], "my own"), "A, my own");
  assert.equal(assembleAnswer([], "  just custom  "), "just custom");
  assert.equal(assembleAnswer(["", "  ", "X"], ""), "X");
});

class FakeKeys implements KeySource {
  private hs = new Set<(k: Key) => void>();
  onKey(h: (k: Key) => void): () => void {
    this.hs.add(h);
    return () => this.hs.delete(h);
  }
  onPaste(): () => void {
    return () => {};
  }
  start(): void {}
  stop(): void {}
  emit(k: Partial<Key>): void {
    for (const h of [...this.hs]) h({ sequence: "", ctrl: false, meta: false, shift: false, ...k });
  }
  type(s: string): void {
    for (const ch of s) this.emit({ sequence: ch });
  }
}
class FakeScreen implements Screen {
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

const theme = themeFor("never");
const deps = () => ({ keys: new FakeKeys(), screen: new FakeScreen(), theme });

test("single-select: Down then Enter returns the second option", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "Which API?", options: [{ label: "Open-Meteo" }, { label: "OpenWeather" }] });
  d.keys.emit({ name: "down" });
  d.keys.emit({ name: "return" });
  assert.equal(await p, "OpenWeather");
});

test("single-select: choosing 'Something else' captures a typed custom answer", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "Which API?", options: [{ label: "Open-Meteo" }] });
  d.keys.emit({ name: "down" }); // move to the "✎ Something else" row (index 1)
  d.keys.emit({ name: "return" }); // open custom text
  d.keys.type("WeatherAPI.com");
  d.keys.emit({ name: "return" });
  assert.equal(await p, "WeatherAPI.com");
});

test("multi-select: Space toggles, Enter confirms the chosen labels", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "Pick features", multiSelect: true, options: [{ label: "Dark mode" }, { label: "Export" }, { label: "Sync" }] });
  d.keys.emit({ name: "space" }); // toggle Dark mode (index 0)
  d.keys.emit({ name: "down" });
  d.keys.emit({ name: "down" });
  d.keys.emit({ name: "space" }); // toggle Sync (index 2)
  d.keys.emit({ name: "return" }); // confirm
  assert.equal(await p, "Dark mode, Sync");
});

test("Esc cancels → empty answer (the tool then tells the model to use its judgment)", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "Which API?", options: [{ label: "A" }] });
  d.keys.emit({ name: "escape" });
  assert.equal(await p, "");
});

test("a question with NO options goes straight to free-text", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "What should I name it?" });
  d.keys.type("planner");
  d.keys.emit({ name: "return" });
  assert.equal(await p, "planner");
});

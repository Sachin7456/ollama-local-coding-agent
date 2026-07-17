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
  private ps = new Set<(t: string) => void>();
  onKey(h: (k: Key) => void): () => void {
    this.hs.add(h);
    return () => this.hs.delete(h);
  }
  onPaste(h: (t: string) => void): () => void {
    this.ps.add(h);
    return () => this.ps.delete(h);
  }
  start(): void {}
  stop(): void {}
  emit(k: Partial<Key>): void {
    for (const h of [...this.hs]) h({ sequence: "", ctrl: false, meta: false, shift: false, ...k });
  }
  type(s: string): void {
    for (const ch of s) this.emit({ sequence: ch });
  }
  paste(t: string): void {
    for (const h of [...this.ps]) h(t);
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

test("custom answer: PASTE works (was silently dropped) — newlines flatten to spaces in the one-line field", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "DB?", options: [{ label: "PostgreSQL" }] });
  d.keys.emit({ name: "down" }); //   → "✎ Something else"
  d.keys.emit({ name: "return" }); // open the custom field
  d.keys.paste("use mongodb local\r\ndb name qween-db"); // bracketed paste, multi-line
  d.keys.type("!"); //                paste + typing compose
  d.keys.emit({ name: "return" });
  assert.equal(await p, "use mongodb local db name qween-db!");
});

test("custom answer: the placeholder hint vanishes at the FIRST character; the option row drops its ❯ while typing", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "DB?", options: [{ label: "PostgreSQL" }] });
  d.keys.emit({ name: "down" });
  d.keys.emit({ name: "return" }); // custom mode, empty field → the hint placeholder shows
  const emptyFrame = d.screen.out.slice(d.screen.out.lastIndexOf("╭")); // frames start at the question box corner
  assert.ok(emptyFrame.includes("(type your answer"), "placeholder shown while the field is empty");
  assert.ok(!emptyFrame.includes("❯ ✎ Something else"), "the option row loses the ❯ once typing owns the caret");
  d.keys.type("m"); // first character → the placeholder must disappear
  const typedFrame = d.screen.out.slice(d.screen.out.lastIndexOf("╭"));
  assert.ok(!typedFrame.includes("(type your answer"), "placeholder GONE after the first character");
  assert.ok(typedFrame.includes("❯ m"), "the typed text sits on the input line");
  d.keys.emit({ name: "return" });
  assert.equal(await p, "m");
});

test("paste BEFORE entering custom mode is ignored (choice list has no text field)", async () => {
  const d = deps();
  const p = runQuestion(d, { question: "DB?", options: [{ label: "A" }] });
  d.keys.paste("stray paste");
  d.keys.emit({ name: "return" }); // select the first option normally
  assert.equal(await p, "A");
});

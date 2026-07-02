// Auto-tests: terminal-native notification dialects, sanitization, tmux wrapping (pure). Assertions are EXACT
// strings (a prior "includes/endsWith" version was too weak to catch a double-BEL and a swallowed tmux bell).

import { test } from "node:test";
import assert from "node:assert/strict";
import { detectDialect, notifySeq, sanitizeNotifyText, wrapForMux, terminalNotify } from "../src/ui/notifyChannel.ts";

const bells = (s: string): number => (s.match(/\x07/g) ?? []).length;

test("detectDialect: kitty / ghostty / iterm2+wezterm / fallback bell", () => {
  assert.equal(detectDialect({ KITTY_WINDOW_ID: "1" }), "osc99");
  assert.equal(detectDialect({ TERM: "xterm-kitty" }), "osc99");
  assert.equal(detectDialect({ TERM: "xterm-ghostty" }), "osc777");
  assert.equal(detectDialect({ TERM: "rxvt-unicode-256color" }), "osc777");
  assert.equal(detectDialect({ TERM_PROGRAM: "iTerm.app" }), "osc9");
  assert.equal(detectDialect({ TERM_PROGRAM: "WezTerm" }), "osc9");
  assert.equal(detectDialect({ LC_TERMINAL: "iTerm2" }), "osc9"); // over SSH
  assert.equal(detectDialect({ WT_SESSION: "x" }), "bell"); // Windows Terminal → bell
  assert.equal(detectDialect({}), "bell");
});

test("notifySeq: EXACT per-dialect framing", () => {
  assert.equal(notifySeq("osc9", "qwen", "done"), "\x1b]9;qwen: done\x07");
  assert.equal(notifySeq("osc777", "qwen", "done"), "\x1b]777;notify;qwen;done\x07");
  assert.equal(notifySeq("osc99", "qwen", "done"), "\x1b]99;o=unfocused;qwen: done\x1b\\"); // ST-terminated
  assert.equal(notifySeq("bell", "qwen", "done"), "\x07");
});

test("sanitizeNotifyText: strips separators + C0/C1 controls", () => {
  assert.equal(sanitizeNotifyText("a;b\x1bc\x07d"), "a b c d");
  assert.equal(sanitizeNotifyText("x\x9cy\x9dz"), "x y z"); // 8-bit ST/OSC can't break the frame
  assert.equal(notifySeq("osc777", "t;tle", "b;dy"), "\x1b]777;notify;t tle;b dy\x07"); // framing intact
});

test("wrapForMux: tmux DCS passthrough with doubled ESC; no-op outside tmux", () => {
  const seq = "\x1b]9;t: b\x07";
  assert.equal(wrapForMux(seq, {}), seq);
  const wrapped = wrapForMux(seq, { TMUX: "/tmp/tmux-1000/default,123,0" });
  assert.ok(wrapped.startsWith("\x1bPtmux;") && wrapped.endsWith("\x1b\\"));
  assert.ok(wrapped.includes("\x1b\x1b]9;"), "inner ESC doubled");
});

test("terminalNotify: exact payload + BEL count per dialect", () => {
  // osc9/osc777: the sequence alone (its terminator is the only BEL; the popup carries its own sound)
  assert.equal(terminalNotify({ TERM_PROGRAM: "iTerm.app" }, "qwen", "done"), "\x1b]9;qwen: done\x07");
  assert.equal(bells(terminalNotify({ TERM: "xterm-ghostty" }, "qwen", "done")), 1);
  // osc99 (ST-terminated) gets exactly one audible BEL appended
  assert.equal(terminalNotify({ KITTY_WINDOW_ID: "1" }, "qwen", "done"), "\x1b]99;o=unfocused;qwen: done\x1b\\\x07");
  // bell fallback: exactly one BEL
  assert.equal(terminalNotify({}, "qwen", "done"), "\x07");
});

test("terminalNotify: bell dialect is NEVER mux-wrapped (tmux would swallow a DCS-wrapped BEL)", () => {
  assert.equal(terminalNotify({ TMUX: "/tmp/t,1,0", WT_SESSION: "x" }, "t", "b"), "\x07");
  // OSC dialects DO get the wrap inside tmux
  const it = terminalNotify({ TMUX: "/tmp/t,1,0", TERM_PROGRAM: "iTerm.app" }, "t", "b");
  assert.ok(it.startsWith("\x1bPtmux;"));
});

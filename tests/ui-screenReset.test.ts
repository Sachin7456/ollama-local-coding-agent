// Auto-tests: fullResetSeq — the full-reset escape must include the scrollback erase (ED3) exactly where it is
// supported (xterm-alikes + modern Windows terminals) and omit it on the legacy Windows console.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fullResetSeq } from "../src/ui/screenReset.ts";

test("non-Windows: viewport + scrollback + home", () => {
  assert.equal(fullResetSeq({}, "linux"), "\x1b[2J\x1b[3J\x1b[H");
  assert.equal(fullResetSeq({}, "darwin"), "\x1b[2J\x1b[3J\x1b[H");
});

test("modern Windows terminals get ED3 (any of the fingerprint vars)", () => {
  for (const env of [{ WT_SESSION: "x" }, { TERM_PROGRAM: "vscode" }, { ConEmuANSI: "ON" }, { MSYSTEM: "MINGW64" }]) {
    assert.equal(fullResetSeq(env, "win32"), "\x1b[2J\x1b[3J\x1b[H", JSON.stringify(env));
  }
});

test("legacy Windows console: ED2 + home only (no scrollback erase)", () => {
  assert.equal(fullResetSeq({}, "win32"), "\x1b[2J\x1b[H");
});

// Auto-tests: first-run onboarding tips (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { firstRunTips, shortcutsHelp, ONBOARD_MARKER } from "../src/ui/onboarding.ts";
import { makeTheme } from "../src/ui/theme.ts";

test("shortcutsHelp: grouped reference lists the key shortcuts + gestures", () => {
  const s = shortcutsHelp(makeTheme(false));
  assert.match(s, /Keyboard shortcuts/);
  assert.match(s, /Shift\+Tab/);
  assert.match(s, /Ctrl\+R/);
  assert.match(s, /double-click/);
  assert.match(s, /Shift\+drag/);
  assert.ok(shortcutsHelp(makeTheme(true)).includes("\x1b["), "themed adds ANSI");
});

test("firstRunTips: plain text mentions the key comforts", () => {
  const t = firstRunTips(makeTheme(false));
  assert.ok(!t.includes("\x1b["), "plain → no ANSI");
  for (const token of ["/help", "@", "Shift+Tab", "/model", "/resume"]) {
    assert.ok(t.includes(token), `tips mention ${token}`);
  }
});

test("firstRunTips: themed adds ANSI", () => {
  assert.ok(firstRunTips(makeTheme(true)).includes("\x1b["));
});

test("ONBOARD_MARKER is a stable name", () => {
  assert.equal(ONBOARD_MARKER, "onboarded");
});

// Auto-tests: permission-mode cycling (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cycleMode, MODE_CYCLE } from "../src/ui/modes.ts";
import { normalizeKey } from "../src/ui/keys.ts";

test("normalizeKey pins Back-Tab (CSI Z) to tab+shift even when the parser leaves it unlabeled", () => {
  // the field case: ESC[Z arrived with no name/shift → the Shift+Tab mode cycle silently did nothing
  assert.deepEqual(normalizeKey("\x1b[Z", undefined), { sequence: "\x1b[Z", name: "tab", ctrl: false, meta: false, shift: true });
  // parser said something else entirely — the raw sequence still wins
  assert.equal(normalizeKey("\x1b[Z", { name: "Z", meta: true }).name, "tab");
  assert.equal(normalizeKey("\x1b[27;2;9~", undefined).shift, true); // modifyOtherKeys Shift+Tab
  // everything else passes through untouched
  assert.deepEqual(normalizeKey("a", { name: "a" }), { sequence: "a", name: "a", ctrl: false, meta: false, shift: false });
});
import { permissionChoices } from "../src/ui/permissionDialog.ts";

test("cycleMode rotates the safe trio; bypass falls back to default", () => {
  assert.equal(cycleMode("default"), "acceptEdits");
  assert.equal(cycleMode("acceptEdits"), "plan");
  assert.equal(cycleMode("plan"), "default");
  assert.equal(cycleMode("bypass"), "default"); // outside the cycle → start
  assert.ok(!MODE_CYCLE.includes("bypass")); // bypass is never cycled into
});

test("permissionChoices: allow / always / deny with the tool name", () => {
  const c = permissionChoices("bash");
  assert.deepEqual(c.map((x) => x.value), ["allow", "always", "deny"]);
  assert.ok(c[1].label.includes("bash"));
});

test("permissionChoices: destructive (allowAlways:false) → no 'always', Deny is the default (index 0)", () => {
  const c = permissionChoices("bash", { allowAlways: false });
  assert.deepEqual(c.map((x) => x.value), ["deny", "allow"]); // no "always"; Deny first so it's pre-selected
});

// Auto-tests: pure ghost-text suggestion.

import { test } from "node:test";
import assert from "node:assert/strict";
import { suggest } from "../src/ui/autosuggest.ts";

test("suggests the most-recent history entry that extends the prefix", () => {
  const hist = ["fix the parser", "fix the parser bug", "run tests"];
  assert.equal(suggest("fix the parser", hist), " bug"); // most recent extending match
  assert.equal(suggest("run", hist), " tests");
  assert.equal(suggest("", hist), ""); // empty prefix → no suggestion
  assert.equal(suggest("deploy", hist), ""); // no match
  assert.equal(suggest("run tests", hist), ""); // exact (not strictly longer) → nothing
});

test("ranks matches by relevance to the current chat context (not just recency)", () => {
  // both extend "add "; without context the NEWER one wins; with a weather-ish context the weather one wins
  const hist = ["add drag and drop sequencing", "add a weather widget to the planner"];
  assert.equal(suggest("add ", hist), "a weather widget to the planner"); // newest match, no context
  // context talks about drag/sequencing → the drag suggestion becomes most relevant despite being older
  assert.equal(suggest("add ", hist, [], "the drag handle reorders todo items by sequencing"), "drag and drop sequencing");
  // context about weather keeps the weather suggestion
  assert.equal(suggest("add ", hist, [], "fetch the weather forecast for the planner widget"), "a weather widget to the planner");
});

test("falls back to slash-command completion", () => {
  const cmds = ["mode", "model", "compact"];
  assert.equal(suggest("/mod", [], cmds), "e"); // first match "mode"
  assert.equal(suggest("/co", [], cmds), "mpact");
  assert.equal(suggest("/xyz", [], cmds), "");
  assert.equal(suggest("/mode x", [], cmds), ""); // has a space → not a bare command
});

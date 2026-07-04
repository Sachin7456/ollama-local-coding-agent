// Auto-tests: next-step suggestion parsing + prompt building + the best-effort generator (pure / injected chat).

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFollowUps, buildFollowUpMessages, generateFollowUps } from "../src/ui/followups.ts";
import type { ChatMessage } from "../src/model/ollamaClient.ts";

test("parseFollowUps: strips bullets/numbers/quotes, dedupes, caps, drops junk", () => {
  const raw = ["1. Add dark mode toggle", "- Write tests for it", '"Make it mobile-responsive"', "Add dark mode toggle", "x"].join("\n");
  assert.deepEqual(parseFollowUps(raw), ["Add dark mode toggle", "Write tests for it", "Make it mobile-responsive"]);
  // caps at max
  assert.equal(parseFollowUps("a task\nb task\nc task\nd task", 2).length, 2);
  // a long prose sentence is not a suggestion
  assert.deepEqual(parseFollowUps("This is a long explanatory sentence that rambles on well past a short prompt length."), []);
  assert.deepEqual(parseFollowUps(""), []);
});

test("buildFollowUpMessages: system asks for 3 short lines; user carries the recent conversation", () => {
  const hist: ChatMessage[] = [
    { role: "user", content: "make a todo app" },
    { role: "assistant", content: "Created index.html, style.css, script.js." },
  ];
  const msgs = buildFollowUpMessages(hist);
  assert.equal(msgs[0].role, "system");
  assert.match(msgs[0].content as string, /three/i);
  assert.match(msgs[1].content as string, /todo app/);
  assert.match(msgs[1].content as string, /index\.html/);
});

test("generateFollowUps: parses the injected chat reply; empty history → []; errors → []", async () => {
  const hist: ChatMessage[] = [{ role: "user", content: "build it" }, { role: "assistant", content: "done" }];
  const ok = await generateFollowUps({ chat: async () => "Add tests\nAdd dark mode\nDeploy it" }, hist);
  assert.deepEqual(ok, ["Add tests", "Add dark mode", "Deploy it"]);
  assert.deepEqual(await generateFollowUps({ chat: async () => "anything" }, []), []); // no history
  assert.deepEqual(await generateFollowUps({ chat: async () => { throw new Error("model down"); } }, hist), []); // best-effort
});

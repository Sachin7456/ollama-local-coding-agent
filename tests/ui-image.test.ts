// Auto-tests: inline-image protocol detection + sequence builders (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { isImagePath, imageProtocol, iterm2ImageSeq, kittyImageSeq, inlineImageSeq } from "../src/ui/image.ts";

test("isImagePath: by extension, case-insensitive", () => {
  assert.ok(isImagePath("pic.PNG"));
  assert.ok(isImagePath("/a/b/c.jpeg"));
  assert.equal(isImagePath("notes.txt"), false);
  assert.equal(isImagePath("noext"), false);
});

test("imageProtocol: kitty / iterm2 / none from env", () => {
  assert.equal(imageProtocol({ KITTY_WINDOW_ID: "1" }), "kitty");
  assert.equal(imageProtocol({ TERM: "xterm-kitty" }), "kitty");
  assert.equal(imageProtocol({ TERM_PROGRAM: "iTerm.app" }), "iterm2");
  assert.equal(imageProtocol({ TERM_PROGRAM: "WezTerm" }), "iterm2");
  assert.equal(imageProtocol({}), null);
});

test("sequence builders wrap the base64 payload", () => {
  const it = iterm2ImageSeq("QUJD", { name: "a.png" });
  assert.ok(it.startsWith("\x1b]1337;File=inline=1") && it.endsWith("\x07") && it.includes(":QUJD"));
  const ki = kittyImageSeq("QUJD");
  assert.ok(ki.startsWith("\x1b_Ga=T,f=100;QUJD") && ki.endsWith("\x1b\\"));
  assert.equal(inlineImageSeq("kitty", "QUJD"), kittyImageSeq("QUJD"));
});

// Auto-tests: the raw-mode input controller driven headlessly via FAKE KeySource + Screen (DIP). This exercises the
// rich interactive path — palette, paste-expand, ghost-text accept, submit/cancel/eof — WITHOUT a real TTY, catching
// crashes that the non-TTY piped smoke can't (there rl is present and readInput is never used).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readInput } from "../src/ui/inputController.ts";
import { permissionPrompt } from "../src/ui/permissionPrompt.ts";
import { runSelect } from "../src/ui/runSelect.ts";
import type { Key, KeySource, Screen } from "../src/ui/io.ts";
import type { MouseEvent } from "../src/ui/mouse.ts";
import { themeFor } from "../src/ui/theme.ts";

class FakeKeySource implements KeySource {
  private keyHandlers = new Set<(k: Key) => void>();
  private pasteHandlers = new Set<(t: string) => void>();
  private mouseHandlers = new Set<(e: MouseEvent) => void>();
  onKey(h: (k: Key) => void): () => void {
    this.keyHandlers.add(h);
    return () => this.keyHandlers.delete(h);
  }
  onPaste(h: (t: string) => void): () => void {
    this.pasteHandlers.add(h);
    return () => this.pasteHandlers.delete(h);
  }
  onMouse(h: (e: MouseEvent) => void): () => void {
    this.mouseHandlers.add(h);
    return () => this.mouseHandlers.delete(h);
  }
  enabled = 0;
  disabled = 0;
  enableMouse(): void {
    this.enabled++;
  }
  disableMouse(): void {
    this.disabled++;
  }
  start(): void {}
  stop(): void {}
  emit(k: Partial<Key>): void {
    const key: Key = { sequence: "", ctrl: false, meta: false, shift: false, ...k };
    for (const h of [...this.keyHandlers]) h(key);
  }
  type(s: string): void {
    for (const ch of s) this.emit({ sequence: ch });
  }
  paste(t: string): void {
    for (const h of [...this.pasteHandlers]) h(t);
  }
  mouse(e: Partial<MouseEvent>): void {
    const ev: MouseEvent = { button: 0, x: 0, y: 0, pressed: true, motion: false, ...e };
    for (const h of [...this.mouseHandlers]) h(ev);
  }
}

class FakeScreen implements Screen {
  out = "";
  clears = 0; // clearBelow() calls — dialogs/pickers must ERASE themselves when they close
  columns(): number {
    return 80;
  }
  rows(): number {
    return 24;
  }
  write(s: string): void {
    this.out += s;
  }
  clearBelow(): void {
    this.clears++;
  }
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

class ResizableFakeScreen extends FakeScreen {
  cols = 80;
  resizeHandler: (() => void) | null = null;
  columns(): number {
    return this.cols;
  }
  onResize(h: () => void): () => void {
    this.resizeHandler = h;
    return () => {
      this.resizeHandler = null;
    };
  }
}

const theme = themeFor("never");
const run = (drive: (k: FakeKeySource) => void, opts: { history?: string[] } = {}) => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput({ keys, screen, theme }, { prompt: "> ", history: opts.history ?? [], files: () => [] });
  drive(keys);
  return { p, screen };
};

test("types a line and submits on Enter", async () => {
  const { p } = run((k) => {
    k.type("hello");
    k.emit({ name: "return" });
  });
  assert.deepEqual(await p, { kind: "submit", text: "hello" });
});

test("Ctrl+C cancels; Ctrl+D on empty buffer is EOF", async () => {
  const { p: cancel } = run((k) => k.emit({ name: "c", ctrl: true }));
  assert.deepEqual(await cancel, { kind: "cancel" });
  const { p: eof } = run((k) => k.emit({ name: "d", ctrl: true }));
  assert.deepEqual(await eof, { kind: "eof" });
});

test("Ctrl+C on a non-empty line CLEARS it (readline convention); second Ctrl+C cancels", async () => {
  const { p } = run((k) => {
    k.type("draft text");
    k.emit({ name: "c", ctrl: true }); // clears the buffer — must NOT cancel yet
    k.type("hello");
    k.emit({ name: "return" });
  });
  assert.deepEqual(await p, { kind: "submit", text: "hello" }); // the draft is gone, new text submits
  const { p: two } = run((k) => {
    k.type("x");
    k.emit({ name: "c", ctrl: true }); // clear
    k.emit({ name: "c", ctrl: true }); // now empty → cancel
  });
  assert.deepEqual(await two, { kind: "cancel" });
});

test("a large paste collapses to a placeholder and expands back on submit", async () => {
  const big = "L1\nL2\nL3\nL4\nL5\nL6";
  const { p, screen } = run((k) => {
    k.paste(big);
    k.emit({ name: "return" });
  });
  assert.match(screen.out, /\[Pasted text #1 \+6 lines\]/); // placeholder was rendered
  assert.deepEqual(await p, { kind: "submit", text: big }); // expanded on submit
});

test("recalling a big multi-line history entry COLLAPSES to a placeholder (no tall composer → no scrollback leak)", async () => {
  // The bug: Up-recalling a tall multi-line entry rendered all N rows into the pinned composer, which then scrolled
  // into scrollback and stranded as a fake committed turn. Fix: recall reuses the paste collapse. Here we assert the
  // recall renders the 1-line placeholder (not the raw rows) and still submits the FULL text (expanded).
  const big = Array.from({ length: 30 }, (_, i) => `BIGLINE${i + 1}`).join("\n");
  const { p, screen } = run(
    (k) => {
      k.emit({ name: "up" }); // recall the big entry → must collapse, not render 30 rows
      k.emit({ name: "return" }); // submit → expands back to the full text for the model
    },
    { history: [big] },
  );
  const res = await p;
  assert.match(screen.out, /\[Pasted text #1 \+30 lines\]/); // recall rendered the placeholder, not the raw rows
  assert.ok(!screen.out.includes("BIGLINE15"), "the raw middle rows were NOT painted into the composer");
  assert.deepEqual(res, { kind: "submit", text: big }); // the full multi-line text still reaches the model on submit
});

test("editing a recalled big entry (damaging the placeholder) still submits the FULL text, never a broken token", async () => {
  // F1 guard: recall → placeholder; a stray Backspace deletes the trailing "]" so expand() can't resolve it. Without
  // the fallback the model would get the literal broken "[Pasted text #1 +30 lines" and lose the payload.
  const big = Array.from({ length: 30 }, (_, i) => `BIGLINE${i + 1}`).join("\n");
  const { p } = run(
    (k) => {
      k.emit({ name: "up" }); //        recall → "[Pasted text #1 +30 lines]"
      k.emit({ name: "backspace" }); // damage it → "[Pasted text #1 +30 lines"
      k.emit({ name: "return" });
    },
    { history: [big] },
  );
  const res = await p;
  assert.equal(res.kind, "submit");
  assert.ok(!res.text.includes("[Pasted text #"), "no broken placeholder fragment reaches the model");
  assert.equal(res.text, big, "the full recalled text is preserved via the fallback, not silently dropped");
});

test("appending to a recalled big entry keeps the placeholder resolvable → full text + the appended edit submit", async () => {
  const big = Array.from({ length: 30 }, (_, i) => `L${i + 1}`).join("\n");
  const { p } = run(
    (k) => {
      k.emit({ name: "up" }); //  recall → placeholder (intact)
      k.type(" MORE"); //         append after it
      k.emit({ name: "return" });
    },
    { history: [big] },
  );
  assert.deepEqual(await p, { kind: "submit", text: big + " MORE" }); // intact placeholder expands; the append survives
});

test("recalling a SHORT history entry is unchanged (inline, no placeholder)", async () => {
  const { p, screen } = run(
    (k) => {
      k.emit({ name: "up" });
      k.emit({ name: "return" });
    },
    { history: ["a short prompt"] },
  );
  assert.ok(!screen.out.includes("[Pasted text"), "a short recall must NOT collapse");
  assert.deepEqual(await p, { kind: "submit", text: "a short prompt" });
});

test("Esc-Esc clears a non-empty line; Ctrl+S stashes/unstashes; Ctrl+L repaints", async () => {
  const { p } = run((k) => {
    k.type("draft");
    k.emit({ name: "escape" });
    k.emit({ name: "escape" }); // double-Esc → clear
    k.type("real");
    k.emit({ name: "return" });
  });
  assert.deepEqual(await p, { kind: "submit", text: "real" });
  const { p: st } = run((k) => {
    k.type("parked");
    k.emit({ name: "s", ctrl: true }); // stash → buffer empty
    k.emit({ name: "s", ctrl: true }); // unstash → "parked" back
    k.emit({ name: "return" });
  });
  assert.deepEqual(await st, { kind: "submit", text: "parked" });
  const { p: cl, screen } = run((k) => {
    k.type("x");
    k.emit({ name: "l", ctrl: true }); // clear screen + repaint
    k.emit({ name: "return" });
  });
  assert.deepEqual(await cl, { kind: "submit", text: "x" });
  assert.ok(screen.out.includes("\x1b[2J"), "Ctrl+L cleared the screen");
});

test("width change self-heals: full reset + transcript replay + repaint (resize event, missed event, Ctrl+B)", async () => {
  const keys = new FakeKeySource();
  const screen = new ResizableFakeScreen();
  const p = readInput(
    { keys, screen, theme },
    { prompt: "> ", history: [], files: () => [], resetSeq: "<RESET>", replayTail: () => "<TAIL>\n" },
  );
  keys.type("abc");
  // 1) a real resize event: width changed → reset + replay + repaint with the buffer intact
  screen.out = "";
  screen.cols = 60;
  screen.resizeHandler?.();
  assert.ok(screen.out.includes("<RESET>"), "resize wrote the full reset");
  assert.ok(screen.out.includes("<TAIL>"), "resize replayed the transcript tail");
  assert.ok(screen.out.includes("abc"), "composer repainted with the buffer intact");
  // 2) a MISSED resize event: the width changes silently — the next keystroke's paint must still heal
  screen.out = "";
  screen.cols = 40;
  keys.type("d");
  assert.ok(screen.out.includes("<RESET>"), "self-healed on the next paint without any resize event");
  // 3) same-width events are cheap repaints, never resets
  screen.out = "";
  screen.resizeHandler?.();
  assert.ok(!screen.out.includes("<RESET>"), "no reset when the width did not change");
  // 4) Ctrl+B = manual clean slate: reset + replay even at an unchanged width
  screen.out = "";
  keys.emit({ name: "b", ctrl: true });
  assert.ok(screen.out.includes("<RESET>") && screen.out.includes("<TAIL>"), "Ctrl+B forced the clean slate");
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "abcd" });
});

test("mouse: single click does NOT move the caret; a DOUBLE-click does", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput({ keys, screen, theme }, { prompt: "> ", history: [], files: () => [], mouse: true, nowFn: () => 1000 });
  keys.type("hello");
  // frame = 1 row → its top row is the last screen row (bottom-anchored math) → clicks land at y=23
  keys.mouse({ x: 4, y: 23, pressed: true }); // single click...
  keys.mouse({ x: 4, y: 23, pressed: false });
  keys.type("X"); // ...caret stayed at the end
  keys.mouse({ x: 6, y: 23, pressed: true }); // double-click (two presses, same spot)
  keys.mouse({ x: 6, y: 23, pressed: false });
  keys.mouse({ x: 6, y: 23, pressed: true });
  keys.mouse({ x: 6, y: 23, pressed: false });
  keys.type("Y"); // caret moved to column 6 → text index 4 (prompt "> " is 2 cells)
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "hellYoX" });
});

test("mouse: press+drag paints an inverse highlight and copies the selection on release (OSC 52)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  let t = 0;
  const p = readInput(
    { keys, screen, theme },
    { prompt: "> ", history: [], files: () => [], mouse: true, dragSelect: true, replayTail: () => "alpha beta\n", nowFn: () => (t += 1000) },
  );
  keys.type("hi");
  // the first drag motion SNAPS the screen (clean slate + replay + frame) and models THAT layout: content starts
  // at the top → row 0 = "alpha beta" (transcript tail), row 1 = "> hi" (composer frame), rest padded blank
  keys.mouse({ x: 0, y: 0, pressed: true }); // press = arm
  keys.mouse({ x: 4, y: 0, pressed: true, motion: true }); // drag across "alpha" (snap happens here)
  screen.out = "";
  keys.mouse({ x: 4, y: 0, pressed: true, motion: true }); // one more motion (repaint path)
  assert.ok(screen.out.includes("\x1b[7m"), "highlight painted in inverse video");
  keys.mouse({ x: 4, y: 0, pressed: true, button: 2 }); // stray right-button press mid-drag...
  keys.mouse({ x: 4, y: 0, pressed: false, button: 2 }); // ...and its release must NOT end the drag
  assert.ok(!screen.out.includes("]52;"), "right-button release did not fire the copy");
  keys.mouse({ x: 4, y: 0, pressed: false }); // LEFT release = copy + immediate highlight clear (row restore)
  assert.ok(screen.out.includes("]52;"), "OSC 52 copy emitted");
  assert.ok(screen.out.includes(Buffer.from("alpha", "utf8").toString("base64")), "copied exactly the dragged text");
  assert.ok(screen.out.includes("selection → clipboard, 5 chars"), "hint shown");
  assert.ok(screen.out.includes("alpha beta"), "highlighted row restored from the row model on release");
  assert.ok(!screen.out.includes("\x1b[2J"), "no screen wipe to clear the highlight (rows restored in place)");
  keys.type("z");
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "hiz" });
});

test("mouse: a wheel event RELEASES the mouse to the terminal (native scroll); the next keypress re-arms it", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput({ keys, screen, theme }, { prompt: "> ", history: [], files: () => [], mouse: true, nowFn: () => 1 });
  const armed = keys.enabled; // enabled once at startup
  keys.mouse({ button: 64, pressed: true }); // wheel up → hand the mouse back so scrolling works
  assert.equal(keys.disabled, 1, "wheel released mouse tracking");
  keys.type("a"); // typing again → re-arm tracking (enableMouse is a no-op when already on)
  assert.ok(keys.enabled > armed, "keypress re-armed the mouse");
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "a" });
});

test("mouse: without dragSelect a press+drag never paints or copies (caret still moves on double-click)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput({ keys, screen, theme }, { prompt: "> ", history: [], files: () => [], mouse: true, nowFn: () => 1 });
  keys.type("ab");
  keys.mouse({ x: 0, y: 23, pressed: true });
  keys.mouse({ x: 5, y: 23, pressed: true, motion: true });
  keys.mouse({ x: 5, y: 23, pressed: false });
  assert.ok(!screen.out.includes("\x1b[7m"), "no highlight without a screen-mirroring transcript");
  assert.ok(!screen.out.includes("]52;"), "no copy either");
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "ab" });
});

test("ghost-text: Tab accepts the history suggestion (and a bare Tab inserts nothing)", async () => {
  const { p } = run(
    (k) => {
      k.type("git s");
      k.emit({ name: "tab" }); // fills from history → "git status"
      k.emit({ name: "return" });
    },
    { history: ["git status"] },
  );
  assert.deepEqual(await p, { kind: "submit", text: "git status" });
  const { p: bare } = run((k) => {
    k.type("xyz");
    k.emit({ name: "tab" }); // no suggestion → swallowed, no literal tab
    k.emit({ name: "return" });
  });
  assert.deepEqual(await bare, { kind: "submit", text: "xyz" });
});

test("next-step suggestions: empty line shows the model's suggestion; Tab cycles; Right fills it in (editable)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput(
    { keys, screen, theme },
    { prompt: "> ", history: [], files: () => [], suggestions: ["Add dark mode", "Write tests", "Deploy it"] },
  );
  assert.match(screen.out, /Add dark mode/); // shown as ghost on the empty line
  assert.match(screen.out, /Tab: next suggestion \(1\/3\)/);
  screen.out = "";
  keys.emit({ name: "tab" }); // cycle to #2
  assert.match(screen.out, /Write tests/);
  keys.emit({ name: "right" }); // accept #2 into the buffer (does NOT submit)
  keys.type("!"); // still editable
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "Write tests!" });
});

test("next-step suggestions: onControl injects them AFTER the composer opened (empty line updates live)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  let ctl: { setSuggestions: (s: string[]) => void } | null = null;
  const p = readInput(
    { keys, screen, theme },
    { prompt: "> ", history: [], files: () => [], onControl: (c) => (ctl = c) },
  );
  assert.ok(ctl, "control handed to the caller synchronously");
  assert.doesNotMatch(screen.out, /Refactor the parser/); // none yet
  screen.out = "";
  ctl!.setSuggestions(["Refactor the parser", "Add tests"]); // arrive late → injected + repainted
  assert.match(screen.out, /Refactor the parser/);
  keys.emit({ name: "right" }); // accept it
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "Refactor the parser" });
});

test("next-step suggestions: as soon as you type, ghost falls back to history (not the suggestions)", async () => {
  const { p } = run(
    (k) => {
      k.type("git s");
      k.emit({ name: "tab" }); // completes from history, not from the suggestions
      k.emit({ name: "return" });
    },
    { history: ["git status"] },
  );
  assert.deepEqual(await p, { kind: "submit", text: "git status" });
});

test("ghost-text: Right accepts the history suggestion", async () => {
  const { p } = run(
    (k) => {
      k.type("deploy");
      k.emit({ name: "right" }); // accept ghost " to prod"
      k.emit({ name: "return" });
    },
    { history: ["deploy to prod"] },
  );
  assert.deepEqual(await p, { kind: "submit", text: "deploy to prod" });
});

test("typing '/' opens the command palette (renders without crashing)", async () => {
  const { p, screen } = run((k) => {
    k.type("/");
    k.emit({ name: "escape" }); // close palette
    k.emit({ name: "return" }); // submit "/"
  });
  assert.match(screen.out, /help/); // palette listed commands
  assert.equal((await p).kind, "submit");
});

test("Shift+Tab cycles the mode live (buffer preserved) via onModeCycle", async () => {
  let cycles = 0;
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput(
    { keys, screen, theme },
    {
      prompt: "> ",
      history: [],
      files: () => [],
      onModeCycle: () => {
        cycles += 1;
        return "MODE=plan";
      },
    },
  );
  keys.type("hi");
  keys.emit({ name: "tab", shift: true }); // cycle mode
  keys.emit({ name: "return" });
  assert.deepEqual(await p, { kind: "submit", text: "hi" }); // buffer kept across the cycle
  assert.equal(cycles, 1);
  assert.match(screen.out, /MODE=plan/); // refreshed status painted
});

test("Shift+Tab refreshes BOTH mode badges when onModeCycle returns both lines (stale bottom line looked dead)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = readInput(
    { keys, screen, theme },
    {
      prompt: "> ",
      statusLine: "TOP=default",
      footerLine: "BOTTOM=default",
      history: [],
      files: () => [],
      onModeCycle: () => ({ statusLine: "TOP=acceptEdits", footerLine: "BOTTOM=acceptEdits" }),
    },
  );
  keys.emit({ name: "tab", shift: true });
  assert.match(screen.out, /TOP=acceptEdits/);
  assert.match(screen.out, /BOTTOM=acceptEdits/); // the bottom status updates in the SAME keystroke
  keys.emit({ name: "return" });
  assert.equal((await p).kind, "submit");
});

const runPerm = (drive: (k: FakeKeySource) => void, info: { toolName: string; preview?: string } = { toolName: "bash" }) => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = permissionPrompt({ keys, screen, theme }, info);
  drive(keys);
  return { p, screen };
};

test("permission dialog: Enter=allow, a=always, n/Esc=deny, Down+Enter=always", async () => {
  assert.equal(await runPerm((k) => k.emit({ name: "return" })).p, "allow");
  assert.equal(await runPerm((k) => k.emit({ name: "a" })).p, "always");
  assert.equal(await runPerm((k) => k.emit({ name: "n" })).p, "deny");
  assert.equal(await runPerm((k) => k.emit({ name: "escape" })).p, "deny");
  assert.equal(
    await runPerm((k) => {
      k.emit({ name: "down" });
      k.emit({ name: "return" });
    }).p,
    "always",
  );
});

test("permission dialog renders the preview + choices", async () => {
  const { p, screen } = runPerm((k) => k.emit({ name: "n" }), { toolName: "bash", preview: "rm -rf tmp" });
  await p;
  assert.match(screen.out, /\$ rm -rf tmp/); // the command is shown on its own line, marked with a prompt sigil
  assert.match(screen.out, /Always allow bash/);
});

test("an ANSWERED permission dialog erases itself from the screen (no leftover menu in the transcript)", async () => {
  const { p, screen } = runPerm((k) => k.emit({ name: "return" })); // straight Enter → no repaints in between
  await p;
  assert.equal(screen.clears, 1, "the only clearBelow is the closing erase of the dialog region");
  assert.ok(!screen.out.endsWith("\n"), "no stray newline committed after the erase");
});

test("a CLOSED picker erases itself from the screen (search box + list don't stack in the chat)", async () => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = runSelect({ keys, screen, theme }, items, "Pick:");
  keys.emit({ name: "return" });
  assert.equal(await p, "a");
  assert.equal(screen.clears, 1, "the only clearBelow is the closing erase of the picker region");
});

const items = [
  { label: "alpha", value: "a" },
  { label: "beta", value: "b" },
  { label: "gamma", value: "g" },
];
const runPick = (drive: (k: FakeKeySource) => void) => {
  const keys = new FakeKeySource();
  const screen = new FakeScreen();
  const p = runSelect({ keys, screen, theme }, items, "Pick:");
  drive(keys);
  return p;
};

test("runSelect: Enter picks current, Down+Enter next, type-to-filter, Esc cancels", async () => {
  assert.equal(await runPick((k) => k.emit({ name: "return" })), "a");
  assert.equal(
    await runPick((k) => {
      k.emit({ name: "down" });
      k.emit({ name: "return" });
    }),
    "b",
  );
  assert.equal(
    await runPick((k) => {
      k.type("gam"); // filter to "gamma"
      k.emit({ name: "return" });
    }),
    "g",
  );
  assert.equal(await runPick((k) => k.emit({ name: "escape" })), null);
});

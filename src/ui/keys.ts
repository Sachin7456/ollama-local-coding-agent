// NodeKeySource — the real KeySource: turns stdin into normalized Key events via readline.emitKeypressEvents +
// setRawMode, and implements BRACKETED PASTE (DEC mode 2004). Only this module touches raw-mode stdin (SRP).
// Guarded by isTTY: on a non-TTY stream start/stop are no-ops, so the caller falls back to the plain readline path.
//
// Bracketed paste: on start we ask the terminal to frame pastes (ESC[?2004h); the paste then arrives as
// ESC[200~ <content> ESC[201~. We accumulate everything between the markers and emit ONE paste event (not
// per-key), so pasted newlines/slashes can't trigger submit / the command palette. Standard xterm/ECMA-48 sequences.

import readline from "node:readline";
import { stdin, stdout } from "node:process";
import { enableVtInputWin32 } from "./vtInput.ts";
import fs from "node:fs";
import path from "node:path";
import { harnessDir } from "../state/session.ts";
import type { Key, KeySource } from "./io.ts";
import { parseMouseSgr, MOUSE_ON, MOUSE_OFF, type MouseEvent } from "./mouse.ts";

// Diagnostic tap (QWEN_HARNESS_DEBUG_INPUT=1): append every raw keypress/paste event to <harnessDir>/input-debug.log
// so "the click/drop did nothing" mysteries can be answered with the actual bytes the terminal delivered.
const DEBUG_INPUT = process.env.QWEN_HARNESS_DEBUG_INPUT === "1";
function debugLog(kind: string, payload: string): void {
  if (!DEBUG_INPUT) return;
  try {
    fs.appendFileSync(path.join(harnessDir(), "input-debug.log"), `${kind} ${JSON.stringify(payload)}\n`);
  } catch {
    /* diagnostics never break input */
  }
}

const PASTE_ENABLE = "\x1b[?2004h";
const PASTE_DISABLE = "\x1b[?2004l";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const PASTE_CAP = 5_000_000; // safety: flush a runaway paste (missing end marker)

export class NodeKeySource implements KeySource {
  private handlers = new Set<(k: Key) => void>();
  private pasteHandlers = new Set<(text: string) => void>();
  private mouseHandlers = new Set<(e: MouseEvent) => void>();
  private active = false;
  private pasting = false;
  private pasteBuf = "";
  private mouseOn = false;
  private vtReady = false; // win32: the console's VT-input flip is done for this raw-mode session (cheap re-enables)
  private vtFailed = false; // win32: the flip failed this raw-mode session — don't retry on every enableMouse call
  private mouseBuf = ""; // SGR mouse sequences arrive FRAGMENTED through the keypress parser — reassemble here

  private flushPaste(): void {
    const text = this.pasteBuf.replace(/\r\n?/g, "\n"); // normalize CR / CRLF → LF
    this.pasting = false;
    this.pasteBuf = "";
    debugLog("PASTE", text.slice(0, 120));
    for (const h of [...this.pasteHandlers]) h(text);
  }

  private feedPaste(chunk: string): void {
    const end = chunk.indexOf(PASTE_END);
    if (end >= 0) {
      this.pasteBuf += chunk.slice(0, end);
      this.flushPaste();
    } else {
      this.pasteBuf += chunk;
      if (this.pasteBuf.length > PASTE_CAP) this.flushPaste();
    }
  }

  private readonly onKeypress = (str: string | undefined, key: KeypressKey | undefined): void => {
    const seq = key?.sequence ?? str ?? "";
    debugLog(`K name=${key?.name ?? "?"} shift=${key?.shift ? 1 : 0} ctrl=${key?.ctrl ? 1 : 0} pasting=${this.pasting ? 1 : 0} mouse=${this.mouseOn ? 1 : 0}`, seq);
    if (this.pasting) {
      this.feedPaste(seq);
      return;
    }
    // Mouse (SGR-1006): readline's keypress parser doesn't know `CSI < …` and SPLITS it across events, so a whole
    // click never arrives as one sequence — reassemble fragments until the M/m terminator, then dispatch. All
    // fragments are swallowed so a click can never type garbage into the buffer. The assembler runs even when
    // tracking is OFF: reports already in flight when disableMouse() lands must be swallowed too, or they'd type
    // `[<0;12;4M` garbage into whatever is reading keys (dispatch, though, only happens while tracking is on).
    {
      const dispatch = (me: MouseEvent): void => {
        if (!this.mouseOn) return; // stale in-flight report after disableMouse — swallow silently
        for (const h of [...this.mouseHandlers]) h(me);
      };
      if (this.mouseBuf) {
        if (/^[\d;<Mm[\x1b]+$/.test(seq)) {
          this.mouseBuf += seq;
          const m = this.mouseBuf.match(/\x1b\[<\d+;\d+;\d+[Mm]/);
          if (m) {
            const me = parseMouseSgr(m[0]);
            this.mouseBuf = "";
            if (me) dispatch(me);
          } else if (this.mouseBuf.length > 48) {
            this.mouseBuf = ""; // runaway — not a mouse sequence after all
          }
          return;
        }
        this.mouseBuf = ""; // unrelated key interleaved — abandon the fragment, process the key normally
      }
      const start = seq.indexOf("\x1b[<");
      if (start >= 0) {
        this.mouseBuf = seq.slice(start);
        const m = this.mouseBuf.match(/\x1b\[<\d+;\d+;\d+[Mm]/);
        if (m) {
          const me = parseMouseSgr(m[0]);
          this.mouseBuf = "";
          if (me) dispatch(me);
        }
        return;
      }
      const me = parseMouseSgr(seq);
      if (me) {
        dispatch(me);
        return;
      }
    }
    const start = seq.indexOf(PASTE_START);
    if (start >= 0) {
      this.pasting = true;
      this.pasteBuf = "";
      this.feedPaste(seq.slice(start + PASTE_START.length));
      return;
    }
    const k = normalizeKey(seq, key);
    for (const h of [...this.handlers]) h(k);
  };

  // start/stop are DEPTH-COUNTED so one component can hold raw mode for the whole session (the live composer /
  // message queue) while dialogs and prompts nest their own start/stop pairs inside it without tearing it down.
  private depth = 0;

  start(): void {
    this.depth++;
    if (this.active || !stdin.isTTY) return;
    debugLog(`=== SESSION START pid=${process.pid} MOUSE_env=${JSON.stringify(process.env.QWEN_HARNESS_MOUSE)} ===`, "");
    readline.emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdout.write(PASTE_ENABLE);
    stdin.on("keypress", this.onKeypress);
    stdin.resume();
    this.active = true;
  }

  stop(): void {
    this.depth = Math.max(0, this.depth - 1);
    if (this.depth > 0 || !this.active) return; // an outer holder still owns raw mode
    this.disableMouse(); // restore native selection before we hand the terminal back
    this.vtReady = false; // releasing raw mode rewrites the console mode — the VT-input flip is gone with it
    this.vtFailed = false; // a fresh raw session may succeed (different console state) — allow one new attempt
    stdin.off("keypress", this.onKeypress);
    if (stdin.isTTY) {
      stdout.write(PASTE_DISABLE);
      stdin.setRawMode(false);
    }
    this.active = false;
    this.pasting = false;
    this.pasteBuf = "";
  }

  /** Force-release raw mode regardless of nesting (final shutdown only). */
  stopAll(): void {
    this.depth = 1;
    this.stop();
  }

  onKey(handler: (k: Key) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onPaste(handler: (text: string) => void): () => void {
    this.pasteHandlers.add(handler);
    return () => this.pasteHandlers.delete(handler);
  }

  onMouse(handler: (e: MouseEvent) => void): () => void {
    this.mouseHandlers.add(handler);
    return () => this.mouseHandlers.delete(handler);
  }

  enableMouse(): void {
    // Windows: Node's console layer forwards only KEYBOARD input records to stdin — mouse records are silently
    // dropped (field-proven with a byte-level input trace), so naively enabling tracking kills native selection
    // while the clicks never arrive. Escape hatch (vtInput.ts): a one-shot child flips the console's SHARED input
    // buffer into VT-input mode (ENABLE_VIRTUAL_TERMINAL_INPUT), after which a modern terminal encodes mouse
    // reports as ordinary escape-sequence characters that DO flow through to stdin. Tracking is only switched on
    // after the flip is CONFIRMED — on any failure the mouse stays off and native selection keeps working.
    if (process.platform === "win32") {
      const modernTerm = Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM); // legacy conhost can't translate mouse → VT
      if (!modernTerm || this.mouseOn || !stdin.isTTY) {
        debugLog(`MOUSE_ENABLE win32 skipped modern=${modernTerm ? 1 : 0} on=${this.mouseOn ? 1 : 0} tty=${stdin.isTTY ? 1 : 0}`, "");
        return;
      }
      if (this.vtReady) {
        // the console-mode flip survives until raw mode is released — re-enabling tracking is just the escape
        this.mouseOn = true;
        stdout.write(MOUSE_ON);
        return;
      }
      if (this.vtFailed) return; // the flip failed once this raw session — don't respawn the helper per keypress
      this.mouseOn = true; // reserve the slot; a disableMouse() before the flip lands wins (checked below)
      void enableVtInputWin32().then((r) => {
        debugLog(`MOUSE_ENABLE win32 vt-input flip ${r.ok ? "OK" : "FAILED"} detail=${r.detail} on=${this.mouseOn ? 1 : 0} active=${this.active ? 1 : 0}`, "");
        if (!r.ok || !this.active) {
          // flip failed — or raw mode was released while the helper ran (releasing rewrote the console mode, so
          // the flip is void): leave tracking off and vtReady unset so native selection survives
          this.mouseOn = false;
          if (!r.ok) this.vtFailed = true; // remember the failure — retries would spawn a ~1s helper per attempt
          return;
        }
        this.vtReady = true;
        if (this.mouseOn && stdin.isTTY) stdout.write(MOUSE_ON);
      });
      return;
    }
    debugLog(`MOUSE_ENABLE called on=${this.mouseOn ? 1 : 0} tty=${stdin.isTTY ? 1 : 0}`, "");
    if (this.mouseOn || !stdin.isTTY) return;
    stdout.write(MOUSE_ON);
    this.mouseOn = true;
  }

  disableMouse(): void {
    if (!this.mouseOn) return;
    if (stdin.isTTY) stdout.write(MOUSE_OFF);
    this.mouseOn = false;
  }
}

// Node's readline keypress `key` shape (the fields we read).
interface KeypressKey {
  sequence?: string;
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

/**
 * Normalize a readline keypress into our Key shape. Pure — exported for tests.
 * Pinned here (not left to the parser): Back-Tab / Shift+Tab arrives as CSI Z (`ESC[Z`), and not every keypress
 * parser labels it `tab+shift` — on some Windows stacks it came through unlabeled, which silently killed the
 * Shift+Tab mode cycle while `/mode` kept working (field-caught). Match on the RAW sequence so the binding works
 * on every platform that sends it at all.
 */
export function normalizeKey(seq: string, key: KeypressKey | undefined): Key {
  const k: Key = {
    sequence: seq,
    name: key?.name,
    ctrl: Boolean(key?.ctrl),
    meta: Boolean(key?.meta),
    shift: Boolean(key?.shift),
  };
  if (seq === "\x1b[Z" || seq === "\x1b[27;2;9~") {
    // CBT (xterm Back-Tab) — and the modifyOtherKeys encoding of Shift+Tab some emulators use
    k.name = "tab";
    k.shift = true;
    k.ctrl = false;
    k.meta = false;
  }
  return k;
}

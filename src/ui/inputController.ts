// inputController — the raw-mode REPL input orchestrator. Ties the injected KeySource + Screen to the PURE reducers
// (lineEditor, selectList, reverseSearch) and the affordances (/ palette, @ mentions). Returns the submitted line
// (or cancel/eof). DIP: depends only on io.ts interfaces, so it's swappable/fake-able. The interactive redraw itself
// isn't unit-tested (real TTY) — the correctness lives in the pure reducers; this is thin orchestration + repaint.
//
// The real caret is placed each paint via caretRowCol (wrap + gutter aware); complex grapheme/CJK widths are
// best-effort. Extras (all guarded, default-safe): terminal-resize repaint, drag-and-drop file paths, and opt-in
// mouse click-to-move. Callers guard with isTTY and can fall back to plain readline (QWEN_HARNESS_PLAIN_INPUT=1).

import type { KeySource, Screen, Key } from "./io.ts";
import type { Theme } from "./theme.ts";
import * as editor from "./lineEditor.ts";
import * as list from "./selectList.ts";
import * as mentions from "./fileMentions.ts";
import * as rsearch from "./reverseSearch.ts";
import { paletteItems } from "./palette.ts";
import type { CommandSpec } from "./commands.ts";
import { stringWidth } from "./width.ts";
import { PasteStore } from "./paste.ts";
import { suggest } from "./autosuggest.ts";
import { caretRowCol, indexFromRowCol } from "./caret.ts";
import { splitDropTokens, looksLikePath, normalizeDroppedPaths } from "./dnd.ts";
import { isLeftClick, isLeftDrag } from "./mouse.ts";
import { isDoubleClick, orderSpan, extractSelection, renderSelectedRow, type Press, type Cell } from "./mouseSelect.ts";
import { buildViewportRows, type ViewportModel } from "./viewportModel.ts";
import { osc52Copy } from "./clipboard.ts";
import { looksLikeSecret, maskSecrets } from "./secretMask.ts";

export interface InputDeps {
  keys: KeySource;
  screen: Screen;
  theme: Theme;
}

export interface InputOptions {
  prompt: string;
  statusLine?: string;
  history: string[]; // newest-first
  files: () => string[]; // lazy workspace file list for @ (caller caches)
  // Shift+Tab → cycle permission mode; returns the fresh TOP rule — or both lines, so the bottom status (which
  // also names the mode) updates in the same keystroke. A stale bottom line read as "the key does nothing".
  onModeCycle?: () => string | { statusLine: string; footerLine?: string };
  mouse?: boolean; // opt-in (QWEN_HARNESS_MOUSE=1): left-click moves the caret
  footerLine?: string; // rendered BELOW the input/overlays (composer bottom rule + dim status hints)
  initialText?: string; // pre-filled buffer (e.g. a draft typed while the previous turn was still running)
  resetSeq?: string; // full-reset escape for stale-paint recovery (screenReset.fullResetSeq; default = viewport-only)
  replayTail?: () => string; // transcript tail to re-print after a full reset (so a resize doesn't blank the chat)
  suggestContext?: string; // recent conversation text — ghost-text ranks history matches by relevance to it
  suggestions?: string[]; // model-proposed next-step prompts — shown as ghost text on an EMPTY line (Tab cycles)
  onControl?: (ctl: InputControl) => void; // hand the caller a live control (inject suggestions after they arrive)
  dragSelect?: boolean; // enable press+drag selection — ONLY when replayTail mirrors the whole screen (pinned mode),
  // otherwise the highlight would repaint rows with text that was never recorded (and copy the wrong thing)
  nowFn?: () => number; // injectable clock for double-click timing (tests); default Date.now
}

export type InputOutcome = { kind: "submit"; text: string } | { kind: "cancel" } | { kind: "eof" };

/** A live handle onto an open composer — lets the caller push suggestions in AFTER the box is already showing. */
export interface InputControl {
  setSuggestions: (s: string[]) => void;
}

type Overlay =
  | { type: "none" }
  | { type: "palette"; state: list.ListState<CommandSpec> }
  | { type: "argmenu"; name: string; state: list.ListState<string> }
  | { type: "mention"; state: list.ListState<string> }
  | { type: "search"; state: rsearch.SearchState };

export function readInput(deps: InputDeps, opts: InputOptions): Promise<InputOutcome> {
  const { keys, screen, theme } = deps;
  return new Promise<InputOutcome>((resolve) => {
    let ed = opts.initialText ? editor.withText(opts.initialText) : editor.emptyEditor();
    let overlay: Overlay = { type: "none" };
    let histCursor = -1; // -1 = editing the live draft
    let draft = "";
    let lastRows = 0;
    let statusLine = opts.statusLine; // mutable so Shift+Tab can refresh the mode badge live
    let footerLine = opts.footerLine; // mutable for the same reason — the bottom status also names the mode
    let lastCursorRow = 0; // 0-based row (from region top) the cursor was LEFT on after the previous paint
    const pasteStore = new PasteStore(); // bracketed pastes collapse to placeholders, expand on submit
    const recallCache = new Map<string, string>(); // collapse a recalled entry ONCE → stable placeholder id, no per-keystroke churn
    let lastBigRecall: string | null = null; //        raw text of the last COLLAPSED recall → fallback if its token gets damaged
    let unsubResize: () => void = () => {}; // torn down in finish() (assigned below once screen/keys are wired)
    let unsubMouse: () => void = () => {};
    let stash = ""; // Ctrl+S swaps the buffer with this slot (park a half-typed prompt, restore it later)
    let lastEscAt = 0; // double-Esc (within 600ms) clears a non-empty line
    let nextSteps = (opts.suggestions ?? []).filter((s) => s.trim()); // model's next-step suggestions (empty-line ghost)
    let stepIdx = 0; // which next-step suggestion is currently offered as ghost text on an empty line (Tab cycles)
    // Drag-selection state (opt-in mouse): single press ARMS a drag, motion paints the highlight, release copies.
    // A DOUBLE-click is the caret-move gesture. Cleared by any keypress or the next click.
    let selAnchor: Cell | null = null; // press position while the button is held
    let selPoint: Cell | null = null; // latest drag position
    let selModel: ViewportModel | null = null; // screen model captured by the drag-start SNAP (see the mouse block)
    let selPainted: { lo: number; hi: number } | null = null; // rows currently showing highlight
    let selDirty = false; // highlight rows exist on screen (possibly over transcript rows)
    let lastPress: Press | null = null; // for double-click detection
    let flash = ""; // one-shot dim hint under the composer (e.g. "selection copied"), cleared on the next key

    const countRows = (content: string): number => {
      const cols = Math.max(1, screen.columns());
      let rows = 0;
      for (const line of content.split("\n")) rows += Math.max(1, Math.ceil(stringWidth(line) / cols));
      return rows;
    };
    const build = (): string => {
      const parts: string[] = [];
      if (statusLine) parts.push(statusLine);
      const inputLine = editor.renderInput(ed, opts.prompt);
      // Ghost text after the caret (no overlay, caret at end): on an EMPTY line offer the model's next-step
      // suggestion (Tab cycles); once you've typed, fall back to relevance-ranked history completion.
      const ghost =
        overlay.type === "none" && ed.cursor === ed.text.length
          ? ed.text === "" && nextSteps.length > 0
            ? nextSteps[stepIdx % nextSteps.length]
            : suggest(ed.text, opts.history, [], opts.suggestContext ?? "").split("\n")[0]
          : "";
      parts.push(ghost ? inputLine + theme.dim(ghost) : inputLine);
      // When the line is empty and there are several suggestions, hint that Tab cycles them.
      if (ed.text === "" && nextSteps.length > 1 && overlay.type === "none") {
        parts.push(theme.dim(`  ↹ Tab: next suggestion (${(stepIdx % nextSteps.length) + 1}/${nextSteps.length}) · → accept`));
      }
      if (overlay.type === "palette" || overlay.type === "mention" || overlay.type === "argmenu") {
        parts.push(list.renderList(overlay.state, theme, 8, true)); // with a key-hint legend
      } else if (overlay.type === "search") parts.push(rsearch.renderSearch(overlay.state, opts.history, theme, true));
      if (footerLine) parts.push(footerLine); // composer bottom rule + hints (caret math is bottom-relative)
      if (flash) parts.push(flash); // one-shot hint (cleared on the next keypress)
      return parts.join("\n");
    };
    const caretRC = () => caretRowCol(ed.text, ed.cursor, stringWidth(opts.prompt), screen.columns());
    const statusRowsOf = () => (statusLine ? countRows(statusLine) : 0);
    // Width stamp for SELF-HEALING repaints: the terminal width is re-read at the top of EVERY paint and compared
    // to the width the previous frame was painted at. On a mismatch all painted-row math is garbage (the emulator
    // rewrapped our rows — possibly pushing stale copies into scrollback where no erase can reach), so the paint
    // starts with a full reset + transcript replay. This heals even when a resize EVENT was missed or coalesced —
    // the next keystroke's paint fixes the screen. (Recipe notes: THIRD_PARTY_NOTICES §5.)
    let paintedCols = screen.columns();
    const resetSeq = opts.resetSeq ?? "\x1b[2J\x1b[H";
    const cleanSlate = (): void => {
      paintedCols = screen.columns();
      selAnchor = selPoint = null; // any painted highlight is about to be wiped with everything else
      selModel = null;
      selPainted = null;
      selDirty = false;
      screen.write(resetSeq);
      if (opts.replayTail) screen.write(opts.replayTail());
      lastRows = 0; // nothing of ours is on screen anymore
      lastCursorRow = 0;
    };
    // Drop the selection: restore exactly the rows the highlight touched from the same row model that painted them
    // (a full reset here would be disproportionate — it wipes scrollback for a viewport-only cleanup). The restored
    // rows render plain; their styling returns on the next real full reset (resize / Ctrl+B).
    const clearSelection = (): void => {
      const dirty = selDirty;
      const painted = selPainted;
      const model = selModel;
      selAnchor = selPoint = null;
      selModel = null;
      selPainted = null;
      selDirty = false;
      if (!dirty) return;
      if (painted && model) {
        screen.beginSync();
        screen.hideCursor();
        for (let y = Math.max(0, painted.lo); y <= painted.hi && y < model.rows.length; y++) {
          screen.place(y + 1, 1);
          screen.clearLine();
          screen.write(model.rows[y].text);
        }
        screen.place(model.frameTop + 1 + lastCursorRow, 1); // re-park for paint()'s relative math
        screen.endSync();
        paint();
      } else {
        // the row model is gone (e.g. an external clean slate raced us) — a fresh paint is all that's left to do
        paint();
      }
    };
    const paint = (): void => {
      if (screen.columns() !== paintedCols) cleanSlate(); // width changed since the last frame → stale coordinates
      screen.hideCursor(); // avoid flicker while we repaint the region
      const content = build();
      if (lastRows > 0) {
        // return to the region's TOP from wherever the caret was actually left (the caret sits on the INPUT row,
        // which is mid-region when a footer renders below — assuming "last row" here ate one line above per paint)
        screen.up(lastCursorRow);
        screen.cursorTo(0);
        screen.clearBelow();
      }
      screen.write(content);
      lastRows = countRows(content);
      lastCursorRow = lastRows - 1; // cursor is at the end of the last painted line right now
      // place + show the REAL caret exactly where you're editing (skip while an overlay is capturing keys)
      if (overlay.type === "none") {
        const { row, col } = caretRC();
        const target = statusRowsOf() + row;
        screen.moveCursor(0, -Math.max(0, lastRows - 1 - target));
        screen.cursorTo(col);
        lastCursorRow = Math.min(target, lastRows - 1);
        screen.showCursor();
      }
    };
    let done = false;
    const finish = (outcome: InputOutcome): void => {
      if (done) return;
      done = true;
      unsub();
      unsubPaste();
      unsubResize();
      unsubMouse();
      // Release mouse tracking EXPLICITLY: keys.stop() only does it when the raw-mode depth reaches zero, and in
      // pinned/queue mode a session-long holder keeps it above zero — tracking would leak into //editor and turns.
      if (opts.mouse) keys.disableMouse?.();
      keys.stop();
      screen.showCursor();
      // Collapse the whole composer frame out of the transcript: erase the region (rules, hints, overlays) and, on
      // submit, leave ONLY the `❯ message` line behind — the scrollback reads like a clean conversation.
      // Secret tokens in the echo are masked — TYPED keys used to slip past the paste-only masking and sit in
      // scrollback forever (the real text still submits; masking is display-only).
      screen.up(lastCursorRow);
      screen.cursorTo(0);
      screen.clearBelow();
      if (outcome.kind === "submit") {
        const echo = looksLikeSecret(ed.text) ? opts.prompt + maskSecrets(ed.text) : editor.renderInput(ed, opts.prompt);
        screen.write(echo + "\n");
      }
      // Expand any "[Pasted text #N]" placeholders back to their full content before handing the text off. If a big
      // RECALL was collapsed and its placeholder token got edited/damaged (so expand can't resolve it), fall back to
      // the raw recalled text — never hand off a broken "[Pasted text #…" fragment (that silently dropped the payload).
      let out: InputOutcome = outcome;
      if (outcome.kind === "submit") {
        let text = pasteStore.expand(outcome.text);
        if (lastBigRecall !== null && text.includes("[Pasted text #")) text = lastBigRecall;
        out = { kind: "submit", text };
      }
      resolve(out);
    };

    const syncPalette = (): void => {
      if (/^\/[^\s]*$/.test(ed.text)) {
        overlay = { type: "palette", state: { items: paletteItems(), filter: ed.text.slice(1), index: 0 } };
      } else if (overlay.type === "palette") overlay = { type: "none" };
    };
    const syncMention = (): void => {
      const m = mentions.mentionQuery(ed.text, ed.cursor);
      if (m) {
        const items = mentions.fuzzyFilter(m.query, opts.files(), 8).map((f) => ({ label: f, value: f }));
        overlay = { type: "mention", state: { items, filter: "", index: 0 } };
      } else if (overlay.type === "mention") overlay = { type: "none" };
    };

    // A big multi-line (or long) recalled entry would make the pinned composer taller than the viewport; its top rows
    // then scroll into scrollback, where the relative-cursor repaint (screen.up = CSI-A, clamped at the viewport top)
    // can never erase them — they strand as a FAKE committed turn. Collapse it to the SAME placeholder a large paste
    // uses so the composer stays one line; finish() expands it back on submit, so the full text still reaches the
    // model. Short entries recall inline (pasteStore.add returns them raw), byte-identical to before.
    const recallText = (entry: string): string => {
      let insert = recallCache.get(entry);
      if (insert === undefined) {
        insert = pasteStore.add(entry).insert;
        recallCache.set(entry, insert); // re-recalling the same entry (Up/Down) reuses this — no new store entry each time
      }
      lastBigRecall = insert === entry ? null : entry; // collapsed → remember the raw so a damaged token can fall back
      return insert;
    };
    const recallPrev = (): void => {
      if (!opts.history.length) return;
      if (histCursor === -1) draft = ed.text;
      histCursor = Math.min(histCursor + 1, opts.history.length - 1);
      ed = editor.withText(recallText(opts.history[histCursor]));
    };
    const recallNext = (): void => {
      if (histCursor < 0) return;
      histCursor -= 1;
      ed = editor.withText(histCursor === -1 ? draft : recallText(opts.history[histCursor]));
    };

    const onKey = (k: Key): void => {
      if (k.name !== "escape") lastEscAt = 0; // ANY other key breaks an Esc-Esc chain — wherever it's handled
      // Re-arm mouse tracking after a wheel-scroll released it (enableMouse is a no-op while already on).
      if (opts.mouse && keys.enableMouse) keys.enableMouse();
      if (flash || selDirty) {
        // any keypress dismisses the one-shot hint and the mouse-selection highlight (terminal convention)
        flash = "";
        clearSelection();
      }
      // Ctrl+C (readline convention): close an open overlay, else clear a non-empty line, else report cancel
      // (the caller turns an empty-line cancel into "press again to exit").
      if (k.ctrl && k.name === "c") {
        if (overlay.type !== "none") {
          overlay = { type: "none" };
          return paint();
        }
        if (ed.text !== "") {
          ed = editor.emptyEditor();
          histCursor = -1;
          return paint();
        }
        return finish({ kind: "cancel" });
      }
      if (k.ctrl && k.name === "d" && ed.text === "") return finish({ kind: "eof" });
      // Shift+Tab (CBT \x1b[Z → {name:"tab",shift:true}) cycles the permission mode live, keeping the typed buffer.
      if (k.name === "tab" && k.shift) {
        if (opts.onModeCycle) {
          const fresh = opts.onModeCycle();
          if (typeof fresh === "string") {
            statusLine = fresh;
          } else {
            statusLine = fresh.statusLine;
            if (fresh.footerLine !== undefined) footerLine = fresh.footerLine; // bottom mode badge updates too
          }
          paint();
        }
        return;
      }

      // --- palette overlay ---
      if (overlay.type === "palette") {
        if (k.name === "up" || k.name === "down" || k.name === "return" || k.name === "escape") {
          const r = list.applyKey(overlay.state, k);
          if (r.cancelled) {
            overlay = { type: "none" };
            return paint();
          }
          if (r.chosen) {
            const spec = r.chosen;
            if (spec.options && spec.options.length > 0) {
              // open a submenu of the command's choosable argument values
              overlay = { type: "argmenu", name: spec.name, state: list.makeList(spec.options.map((o) => ({ label: o, value: o }))) };
              return paint();
            }
            if (spec.usage) {
              ed = editor.withText(`/${spec.name} `); // free-text args → drop into the buffer
              overlay = { type: "none" };
              return paint();
            }
            return finish({ kind: "submit", text: `/${spec.name}` }); // no-arg → run now
          }
          overlay = { type: "palette", state: r.state };
          return paint();
        }
        ed = editor.applyKey(ed, k).state; // typing edits the "/query" buffer
        syncPalette();
        return paint();
      }

      // --- argument submenu (a command's choosable values) ---
      if (overlay.type === "argmenu") {
        const r = list.applyKey(overlay.state, k); // handles arrows / typing-filter / Enter / Esc
        if (r.cancelled) {
          overlay = { type: "none" };
          return paint();
        }
        if (r.chosen !== undefined) return finish({ kind: "submit", text: `/${overlay.name} ${r.chosen}` });
        overlay = { type: "argmenu", name: overlay.name, state: r.state };
        return paint();
      }

      // --- @-mention overlay ---
      if (overlay.type === "mention") {
        if (k.name === "up" || k.name === "down" || k.name === "return" || k.name === "escape") {
          const r = list.applyKey(overlay.state, k);
          if (r.cancelled) {
            overlay = { type: "none" };
            return paint();
          }
          if (r.chosen) {
            const mm = mentions.applyMention(ed.text, ed.cursor, r.chosen);
            ed = editor.replace(ed, mm.text, mm.cursor);
            overlay = { type: "none" };
            return paint();
          }
          overlay = { type: "mention", state: r.state };
          return paint();
        }
        ed = editor.applyKey(ed, k).state;
        syncMention();
        return paint();
      }

      // --- reverse-search overlay ---
      if (overlay.type === "search") {
        const r = rsearch.applyKey(overlay.state, k, opts.history);
        if (r.cancel) {
          overlay = { type: "none" };
          return paint();
        }
        if (r.accept !== undefined) {
          ed = editor.withText(recallText(r.accept)); // collapse a big reverse-search hit too (same leak vector)
          overlay = { type: "none" };
          return paint();
        }
        overlay = { type: "search", state: r.state };
        return paint();
      }

      // --- no overlay ---
      if (k.ctrl && k.name === "r") {
        overlay = { type: "search", state: rsearch.makeSearch() };
        return paint();
      }
      // Ctrl+L: readline convention — full clean slate (viewport + scrollback junk) and repaint from the top.
      if (k.ctrl && k.name === "l") {
        cleanSlate();
        return paint();
      }
      // Ctrl+S: stash/unstash — swap the buffer with the stash slot (park a draft, run something else, restore).
      // A swap never loses text: the old stash lands back in the buffer.
      if (k.ctrl && k.name === "s") {
        const cur = ed.text;
        ed = editor.replace(editor.emptyEditor(), stash, stash.length);
        stash = cur;
        histCursor = -1; // the swap is an edit — Up must snapshot THIS buffer as the draft
        return paint();
      }
      // Esc-Esc on a non-empty line clears it (single Esc stays a no-op so menus/overlays keep their meaning).
      if (k.name === "escape") {
        const now = Date.now();
        if (ed.text !== "" && now - lastEscAt < 600) {
          ed = editor.emptyEditor();
          histCursor = -1;
          lastEscAt = 0;
          return paint();
        }
        lastEscAt = now;
        return;
      }
      // Ctrl+B (or Ctrl+End where the keyboard has one): CLEAN-SLATE redraw — same as Ctrl+L. This is also the
      // cleanup key for any leftover junk (a width-resize deposits rewrapped copies into SCROLLBACK, which only the
      // full reset's ED3 can remove — a plain viewport clear provably cannot).
      if (k.ctrl && (k.name === "end" || k.name === "b")) {
        cleanSlate();
        return paint();
      }
      // Empty line + model next-step suggestions: Tab CYCLES them, Right/End ACCEPTS the current one into the buffer.
      if (ed.text === "" && nextSteps.length > 0 && overlay.type === "none") {
        if (k.name === "tab" && !k.shift) {
          stepIdx = (stepIdx + 1) % nextSteps.length; // cycle to the next suggestion
          return paint();
        }
        if (k.name === "right" || k.name === "end") {
          const pick = nextSteps[stepIdx % nextSteps.length];
          ed = editor.replace(ed, pick, pick.length); // fill it in (editable, not auto-submitted)
          return paint();
        }
      }
      // accept the ghost-text suggestion: Right/End/Tab at end of buffer (Tab = the muscle-memory fill key)
      if ((k.name === "right" || k.name === "end" || (k.name === "tab" && !k.shift)) && ed.cursor === ed.text.length) {
        const g = suggest(ed.text, opts.history, [], opts.suggestContext ?? "").split("\n")[0];
        if (g) {
          ed = editor.replace(ed, ed.text + g, ed.text.length + g.length);
          return paint();
        }
        if (k.name === "tab") return; // Tab with no suggestion: swallow (don't insert a literal tab)
      }
      const r = editor.applyKey(ed, k);
      if (r.submit !== undefined) return finish({ kind: "submit", text: r.submit });
      if (r.history === "prev") {
        recallPrev();
        return paint();
      }
      if (r.history === "next") {
        recallNext();
        return paint();
      }
      ed = r.state;
      histCursor = -1;
      syncPalette();
      if (overlay.type === "none") syncMention();
      return paint();
    };

    const unsub = keys.onKey(onKey);
    const unsubPaste = keys.onPaste((text) => {
      // Drag-and-drop: when the WHOLE paste is file path(s) (terminals quote/space-escape them), insert clean paths
      // instead of collapsing to a placeholder. Otherwise fall back to the normal large-paste placeholder.
      // A paste that LOOKS LIKE A SECRET is always collapsed (never echoed into scrollback); it still expands into
      // the submitted message — masking is display-only.
      const tokens = splitDropTokens(text);
      const isDrop = tokens.length > 0 && tokens.every(looksLikePath);
      const secret = !isDrop && looksLikeSecret(text);
      const insert = isDrop
        ? normalizeDroppedPaths(text).join(" ") // unquoted + drive letter uppercased
        : pasteStore.add(text, secret ? { maxLines: 0, maxChars: 0 } : {}).insert;
      ed = editor.replace(ed, ed.text.slice(0, ed.cursor) + insert + ed.text.slice(ed.cursor), ed.cursor + insert.length);
      histCursor = -1;
      syncPalette();
      if (overlay.type === "none") syncMention();
      paint();
    });
    // Terminal resize (SIGWINCH): handled SYNCHRONOUSLY — paint() re-reads the width and takes the full-reset path
    // itself when it changed (see paintedCols above). Debouncing was tried and REVERTED: it opens a window where the
    // terminal has the new width but our frame has old coordinates, so any mid-window keystroke repaint garbles the
    // screen, and the drag's rewrapped deposits in scrollback survived the viewport-only clear anyway. Synchronous
    // full-reset paints are each atomic (the reset + replay + frame land in one write burst), so a drag just shows
    // a stream of clean frames.
    unsubResize = screen.onResize
      ? screen.onResize(() => {
          if (done) return; // the composer already finished — never paint over whatever came after
          paint();
        })
      : () => {};
    // Mouse (opt-in): DOUBLE-click moves the caret; a single press+drag paints a selection (inverse video) and
    // copies it on release (OSC 52 → system clipboard), exactly like native terminal selection — which tracking
    // mode takes away, so we give it back ourselves. Best-effort screen math — assumes the painted content ends at
    // the bottom rows (the common case after output scrolls up; same assumption the caret mapping always made).
    if (opts.mouse && keys.onMouse && keys.enableMouse) {
      keys.enableMouse();
      const caretFromClick = (e: Cell): void => {
        const cols = Math.max(1, screen.columns());
        const blockTop = screen.rows() - lastRows + 1; // 1-based top row of the painted region
        const rowInInput = e.y + 1 - blockTop - statusRowsOf();
        if (rowInInput < 0) return;
        const idx = indexFromRowCol(ed.text, rowInInput, e.x, stringWidth(opts.prompt), cols);
        ed = editor.replace(ed, ed.text, idx); // same text, moved caret
        paint();
      };
      const paintSelection = (): void => {
        if (!selAnchor || !selPoint || !selModel) return;
        const span = orderSpan(selAnchor, selPoint);
        // repaint the union of the previous and the current highlight range, so rows the drag LEFT go plain again
        const lo = Math.max(0, Math.min(span.from.y, selPainted ? selPainted.lo : span.from.y));
        const hi = Math.min(selModel.rows.length - 1, Math.max(span.to.y, selPainted ? selPainted.hi : span.to.y));
        screen.beginSync();
        screen.hideCursor();
        for (let y = lo; y <= hi; y++) {
          const row = selModel.rows[y];
          screen.place(y + 1, 1);
          screen.clearLine();
          if (y >= span.from.y && y <= span.to.y) {
            const fromCol = y === span.from.y ? span.from.x : 0;
            const toCol = y === span.to.y ? span.to.x : Number.MAX_SAFE_INTEGER;
            screen.write(renderSelectedRow(row.text, fromCol, toCol));
          } else {
            screen.write(row.text); // plain re-render (styling returns on the clean slate when selection clears)
          }
        }
        selPainted = { lo: span.from.y, hi: span.to.y };
        selDirty = true;
        // park the cursor back where paint() left it so the next relative repaint still lines up
        screen.place(selModel.frameTop + 1 + lastCursorRow, 1);
        screen.endSync();
      };
      const now = opts.nowFn ?? Date.now;
      unsubMouse = keys.onMouse((e) => {
        if (overlay.type !== "none") return;
        // Wheel = the user wants to SCROLL — something only the terminal can do on the normal buffer. Hand the
        // mouse back immediately (this first notch is consumed; every next one scrolls natively), and the next
        // keypress re-arms tracking (see onKey's re-arm line). Far better than swallowing scrolling wholesale.
        if (e.button === 64 || e.button === 65) {
          keys.disableMouse?.();
          return;
        }
        if (opts.dragSelect && isLeftDrag(e) && selAnchor) {
          if (!selModel) {
            // SNAP at drag start: guessing how an arbitrary screen is laid out proved wrong in the field (blank
            // model rows painted over real content = "text disappears"). So make the screen MATCH the model by
            // construction: one clean slate + replay + frame repaint from home, then model that exact layout.
            const anchor = selAnchor; // cleanSlate() clears selection state — carry the arm across the snap
            screen.beginSync();
            cleanSlate();
            paint();
            screen.endSync();
            selAnchor = anchor;
            selModel = buildViewportRows(opts.replayTail ? opts.replayTail() : "", build(), Math.max(1, screen.columns()), screen.rows());
          }
          selPoint = { x: e.x, y: e.y };
          paintSelection();
          return;
        }
        if (isLeftClick(e)) {
          const press: Press = { at: now(), x: e.x, y: e.y };
          const dbl = isDoubleClick(lastPress, press);
          lastPress = press;
          clearSelection(); // a fresh press always dismisses the previous highlight
          if (dbl) return caretFromClick(press); // double-click = the deliberate caret-move gesture
          if (opts.dragSelect) selAnchor = { x: e.x, y: e.y }; // single press only ARMS a drag-selection
          return;
        }
        if (!e.pressed && (e.button & 0b11000011) === 0 && selAnchor) {
          // LEFT release (right/middle/wheel don't end a drag): a real drag copies its selection; a plain
          // click (no drag) does nothing on its own — the caret only moves on double-click
          if (selPoint && selModel && (selPoint.x !== selAnchor.x || selPoint.y !== selAnchor.y)) {
            const text = extractSelection(selModel.rows, selAnchor, selPoint);
            if (text.trim()) {
              const c = osc52Copy(text, process.env);
              screen.write(c.seq); // the terminal puts it on the system clipboard (works over SSH too)
              flash = theme.dim(`(selection → clipboard, ${c.copied} chars${c.truncated ? ", truncated" : ""})`);
            }
            lastPress = null; // a drag is not the first half of a double-click
            // Clear the highlight NOW, while the screen still has the exact geometry the snap modeled — the
            // hint row the clear's repaint adds can grow the frame and scroll everything up, after which the
            // painted row indices would be stale (a deferred clear then restores rows one row off).
            clearSelection(); // restores the touched rows, then paint() shows the hint + the cursor again
          } else {
            selAnchor = null; // a plain click never painted anything — just disarm
            selPoint = null;
          }
        }
      });
    }
    // Live control: suggestions are generated AFTER the composer is already on screen (so the box never waits on a
    // model call). When they arrive, update the ghost text — but only if the line is still empty (don't yank text
    // the user has begun typing) and the composer is still open.
    opts.onControl?.({
      setSuggestions: (s: string[]) => {
        if (done) return;
        nextSteps = s.filter((x) => x.trim());
        stepIdx = 0;
        if (ed.text === "" && overlay.type === "none") paint();
      },
    });
    keys.start();
    screen.hideCursor();
    paint();
  });
}

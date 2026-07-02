// Terminal-NATIVE notifications: one escape sequence written to the terminal pops an OS notification — no spawned
// process, no OS permissions, works over SSH. Dialect is chosen from the environment (each terminal family speaks a
// different sequence); anything unknown falls back to the audible bell. Inside tmux the sequence must be wrapped in a
// DCS passthrough or tmux eats it. All builders are PURE strings → fully unit-testable.
//
// Dialects: kitty OSC 99 (structured; o=unfocused lets the TERMINAL suppress it while focused), rxvt/ghostty/foot
// OSC 777 (title+body), iTerm2/WezTerm OSC 9 (single text), else BEL. Windows Terminal has no OSC-notify yet → BEL.

const ESC = "\x1b";
const BEL = "\x07";
const ST = `${ESC}\\`;

export type NotifyDialect = "osc99" | "osc777" | "osc9" | "bell";

/** Pick the terminal's notification dialect from env. Pure → testable. */
export function detectDialect(env: Record<string, string | undefined>): NotifyDialect {
  const term = (env.TERM ?? "").toLowerCase();
  const prog = env.TERM_PROGRAM ?? "";
  if (env.KITTY_WINDOW_ID || term.includes("kitty")) return "osc99";
  if (term.includes("ghostty") || term.includes("rxvt") || term.includes("foot")) return "osc777";
  if (prog === "iTerm.app" || prog === "WezTerm" || env.LC_TERMINAL === "iTerm2") return "osc9";
  return "bell";
}

/** Strip characters that would break the sequence framing (separators + C0/C1 controls incl. 8-bit ST/OSC). Pure. */
export function sanitizeNotifyText(s: string): string {
  return s.replace(/[;\x00-\x1f\x7f-\x9f]/g, " ").trim();
}

/** Build the notification sequence for a dialect. `bell` yields BEL (the universal fallback). Pure. */
export function notifySeq(dialect: NotifyDialect, title: string, body: string): string {
  const t = sanitizeNotifyText(title) || "qwen-harness";
  const b = sanitizeNotifyText(body);
  switch (dialect) {
    case "osc99":
      // kitty desktop-notification protocol: metadata `o` ("occasion") takes the NAMED values always|unfocused|
      // invisible — o=unfocused makes the TERMINAL suppress the popup while its window is focused. ST-terminated.
      return `${ESC}]99;o=unfocused;${t}: ${b}${ST}`;
    case "osc777":
      return `${ESC}]777;notify;${t};${b}${BEL}`;
    case "osc9":
      return `${ESC}]9;${t}: ${b}${BEL}`;
    case "bell":
      return BEL;
  }
}

/** Wrap a sequence in a tmux DCS passthrough (tmux swallows raw OSC otherwise). Pure. */
export function wrapForMux(seq: string, env: Record<string, string | undefined>): string {
  if (!env.TMUX) return seq;
  // Inside the passthrough every ESC must be doubled; requires `allow-passthrough on` (tmux 3.3+).
  return `${ESC}Ptmux;${seq.replace(/\x1b/g, `${ESC}${ESC}`)}${ST}`;
}

/**
 * The full terminal-notify payload for this environment. Per dialect:
 *   bell   → a bare BEL, NEVER mux-wrapped (tmux passes BEL through natively; a DCS-wrapped BEL is swallowed when
 *            allow-passthrough is off — the common default — leaving the user with no notification at all).
 *   osc9/osc777 → the sequence alone (BEL is their OSC terminator, and the desktop popup carries its own sound —
 *            appending another BEL would double-beep).
 *   osc99  → the ST-terminated sequence + one audible BEL.
 * Pure — the caller writes it to the TTY.
 */
export function terminalNotify(env: Record<string, string | undefined>, title: string, body: string): string {
  const dialect = detectDialect(env);
  if (dialect === "bell") return BEL;
  const seq = wrapForMux(notifySeq(dialect, title, body), env);
  return dialect === "osc99" ? seq + BEL : seq;
}

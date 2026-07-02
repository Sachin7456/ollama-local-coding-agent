// Clipboard copy via OSC 52: writing one escape sequence puts text on the SYSTEM clipboard — works over SSH and in
// every modern terminal (Windows Terminal, kitty, iTerm2, WezTerm, xterm) with no spawned process. The de-facto size
// cap is ~100KB of encoded payload (~74KB raw) — we truncate and tell the caller. tmux needs the DCS passthrough
// (reused from notifyChannel). Pure builders → unit-testable; the caller writes the sequence to the TTY.

import { wrapForMux } from "./notifyChannel.ts";

/** Raw-text budget that keeps base64(text) under the common ~100KB OSC-52 payload cap. */
export const OSC52_RAW_CAP = 74_000;

export interface CopySeq {
  seq: string;
  copied: number; // chars actually placed on the clipboard
  truncated: boolean;
}

/** Build the OSC-52 copy sequence for `text` (c = the system clipboard selection). Pure.
 *  The cap is budgeted in UTF-8 BYTES (terminals cap the encoded payload, not chars) and truncation never splits a
 *  code point — a cut multi-byte sequence decodes to U+FFFD, which we strip from the tail. */
export function osc52Copy(text: string, env: Record<string, string | undefined> = {}): CopySeq {
  let payload = text;
  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > OSC52_RAW_CAP) {
    payload = Buffer.from(text, "utf8").subarray(0, OSC52_RAW_CAP).toString("utf8").replace(/�+$/, "");
    truncated = true;
  }
  const b64 = Buffer.from(payload, "utf8").toString("base64");
  const seq = wrapForMux(`\x1b]52;c;${b64}\x07`, env);
  return { seq, copied: payload.length, truncated };
}

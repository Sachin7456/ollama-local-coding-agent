// Terminal tab/window title (OSC 0): shows what the harness is doing right in the tab. There is no portable way to
// READ the current title back (the xterm report is disabled everywhere for security) and Windows Terminal lacks the
// title stack — so "restore" is best-effort: on exit we set a sane short title (the folder name) rather than trying
// to recover the original. Pure builders → unit-testable; callers gate on isTTY.

/** Title text kept short + control-free (C0/C1 incl. 8-bit ST/OSC; conhost caps titles at 255 chars). The length
 *  cut never leaves a dangling half of a surrogate pair (a lone surrogate renders as U+FFFD in the tab). */
export function sanitizeTitle(s: string): string {
  let t = s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 128);
  const last = t.charCodeAt(t.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1); // trailing high surrogate cut in half
  return t;
}

/** OSC 0 — set icon + window/tab title. */
export function setTitleSeq(title: string): string {
  return `\x1b]0;${sanitizeTitle(title)}\x07`;
}

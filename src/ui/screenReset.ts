// screenReset — the ONE "everything I painted is stale" escape, used after a width-resize and by the redraw keys.
//
// Why ED2 alone is not enough: when the terminal WIDTH changes, the emulator rewraps previously printed rows; rows
// that overflow the viewport get pushed UP into the scrollback buffer, and scrollback cells are immutable — no
// cursor movement or erase can reach them. So every old frame deposited there survives an ED2 (`CSI 2J` clears the
// viewport only) and stacks up as junk. The fix proven by inline-viewport TUIs (see THIRD_PARTY_NOTICES §5:
// ratatui's width-shrink full-clear, pi-tui's render strategies) is a full reset: ED2 + ED3 (`CSI 3J`, erase
// scrollback) + cursor home, followed by a fresh repaint of whatever should be visible.
//
// ED3 support is the only platform wrinkle: xterm-alikes and "modern" Windows terminals (Windows Terminal, the
// VS Code / mintty / ConEmu embedded consoles) honor it; the legacy Windows console does not — it gets ED2 + home
// only (junk there is also far rarer, since legacy conhost does not reflow on resize).
export function fullResetSeq(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  const WIPE = "\x1b[2J\x1b[3J\x1b[H"; // viewport + scrollback + home (2J first: some emulators want the viewport cleared before 3J)
  if (platform !== "win32") return WIPE;
  const modern = Boolean(env.WT_SESSION || env.TERM_PROGRAM || env.ConEmuANSI || env.MSYSTEM);
  return modern ? WIPE : "\x1b[2J\x1b[H";
}

// Mouse reporting (SGR 1006 extended mode). We enable it only on request (QWEN_HARNESS_MOUSE=1) so normal
// terminal text-selection keeps working by default. The wire format for a click is:
//     ESC [ < b ; x ; y M   (button press)      ESC [ < b ; x ; y m   (release)
// where b encodes the button + modifiers and x/y are 1-based cell coordinates. We parse that into a small event
// and let the caller map (x,y) back to a text index (see caret.indexFromRowCol). PURE parser → unit-testable.

// Enable: normal-button tracking (1000) + button-event tracking (1002 — motion while a button is held, which is
// what makes drag-selection possible) + SGR extended coords (1006). Disable restores default (no tracking).
export const MOUSE_ON = "\x1b[?1000h\x1b[?1002h\x1b[?1006h";
export const MOUSE_OFF = "\x1b[?1006l\x1b[?1002l\x1b[?1000l";

export interface MouseEvent {
  button: number; // 0=left, 1=middle, 2=right; wheel = 64 (up) / 65 (down)
  x: number; // 0-based column
  y: number; // 0-based row
  pressed: boolean; // true = press/drag (M), false = release (m)
  motion: boolean; // movement while a button is held (DEC 1002 button-event tracking)
}

const SGR_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;

/** Parse ONE SGR-1006 mouse sequence; returns null for anything that isn't one. Coordinates are converted to 0-based. */
export function parseMouseSgr(seq: string): MouseEvent | null {
  const m = SGR_RE.exec(seq);
  if (!m) return null;
  const button = Number(m[1]);
  const x = Number(m[2]) - 1;
  const y = Number(m[3]) - 1;
  if (x < 0 || y < 0) return null;
  return { button: button & 0b11000011, x, y, pressed: m[4] === "M", motion: (button & 32) !== 0 };
}

/** A plain left-button press (motion events excluded — a drag is not a click). */
export function isLeftClick(e: MouseEvent): boolean {
  return e.pressed && !e.motion && (e.button & 0b11000011) === 0;
}

/** Movement with the left button held down (the selection-drag event). */
export function isLeftDrag(e: MouseEvent): boolean {
  return e.pressed && e.motion && (e.button & 0b11) === 0;
}

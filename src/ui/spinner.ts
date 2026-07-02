// spinner — live "working…" indicator: a frame + verb + elapsed time (+ optional token count). The FORMATTING and
// the pause-aware elapsed timer are PURE/testable (Clock injected, DIP); the animation loop (setInterval + repaint)
// is thin I/O wired by the caller. Pause accounting lets elapsed exclude time spent waiting on a permission dialog.

import type { Clock, Screen } from "./io.ts";
import type { Theme } from "./theme.ts";
import { makeTheme } from "./theme.ts";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** Non-animated stand-in used when motion is reduced (a11y / low-distraction terminals). */
export const STATIC_FRAME = "•";

export function spinnerFrame(tick: number): string {
  return SPINNER_FRAMES[((tick % SPINNER_FRAMES.length) + SPINNER_FRAMES.length) % SPINNER_FRAMES.length];
}

/** Whether to suppress spinner animation. Pure → testable. Set QWEN_HARNESS_REDUCED_MOTION=1 (or NO_MOTION). */
export function prefersReducedMotion(env: Record<string, string | undefined>): boolean {
  const v = env.QWEN_HARNESS_REDUCED_MOTION ?? env.NO_MOTION;
  if (v === undefined) return false;
  const s = v.trim().toLowerCase();
  return s !== "" && s !== "0" && s !== "false" && s !== "off";
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

export interface SpinnerLine {
  verb: string; // "thinking" | "responding" | "using tools" | ...
  elapsedMs: number;
  tokens?: number;
  /** Seconds since the stream last produced output — surfaces a possible stall instead of spinning forever. */
  idleSecs?: number;
}

/** Idle seconds after which the spinner flags the stream as quiet/possibly stalled. */
export const STALL_WARN_SECS = 15;

export function formatSpinner(
  tick: number,
  line: SpinnerLine,
  theme: Theme = makeTheme(false),
  reduced = false,
): string {
  const toks = typeof line.tokens === "number" ? theme.dim(` · ${line.tokens} tok`) : "";
  const stalled =
    typeof line.idleSecs === "number" && line.idleSecs >= STALL_WARN_SECS
      ? theme.warn(` · no output ${Math.floor(line.idleSecs)}s — still waiting (Ctrl+C to cancel)`)
      : "";
  const glyph = reduced ? STATIC_FRAME : spinnerFrame(tick);
  return `${theme.accent(glyph)} ${line.verb}${theme.dim(" " + formatElapsed(line.elapsedMs))}${toks}${stalled}`;
}

/** Elapsed timer that can be paused (e.g. while a permission dialog is open) so "thinking time" excludes the wait. */
export class ElapsedTimer {
  private clock: Clock;
  private startedAt: number;
  private pausedTotal = 0;
  private pausedAt: number | null = null;

  constructor(clock: Clock) {
    this.clock = clock;
    this.startedAt = clock.now();
  }
  pause(): void {
    if (this.pausedAt === null) this.pausedAt = this.clock.now();
  }
  resume(): void {
    if (this.pausedAt !== null) {
      this.pausedTotal += this.clock.now() - this.pausedAt;
      this.pausedAt = null;
    }
  }
  elapsed(): number {
    const now = this.clock.now();
    const pausedNow = this.pausedAt !== null ? now - this.pausedAt : 0;
    return now - this.startedAt - this.pausedTotal - pausedNow;
  }
}

/** Thin animation driver: repaints one spinner line on the current row until stop(). I/O — not unit-tested. */
export function runSpinner(
  screen: Screen,
  theme: Theme,
  verb: string,
  clock: Clock,
  reduced = false,
  idle?: () => number | undefined, // seconds since the stream last produced output (stall surfacing)
): () => void {
  const timer = new ElapsedTimer(clock);
  let tick = 0;
  const paint = (): void => {
    screen.clearLine(); // only our own line — never wipe rows below (a pinned footer lives there)
    screen.write(formatSpinner(tick, { verb, elapsedMs: timer.elapsed(), idleSecs: idle?.() }, theme, reduced));
  };
  paint();
  // Reduced motion: still tick the elapsed clock, but slowly and with a static glyph (no spin).
  const id = setInterval(() => {
    tick++;
    paint();
  }, reduced ? 1000 : 100);
  return () => {
    clearInterval(id);
    screen.clearLine(); // erase the spinner line (own line only) so real output takes its place
  };
}

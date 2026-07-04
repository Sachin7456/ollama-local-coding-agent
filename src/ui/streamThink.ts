// streamThink — a stateful, streaming filter that hides a reasoning model's `<think>…</think>` tokens as they
// arrive, so the raw chain-of-thought never lands in the transcript; the caller instead shows a "💭 thinking"
// indicator + a reasoning-token estimate. Tags may be split across chunks, so a short tail is buffered until the
// next feed. (Remote providers that return reasoning in a SEPARATE field emit no `<think>` here — this is a no-op
// for them.) Pure state machine → unit-testable.

const OPEN = "<think>";
const CLOSE = "</think>";
const MAXTAG = Math.max(OPEN.length, CLOSE.length);

export class ThinkFilter {
  private inThink = false;
  private buf = ""; // may hold a partial tag at the tail between feeds
  reasoningChars = 0; // total characters seen inside think blocks (≈ tokens/4)

  /** True while the stream is currently inside a `<think>` block. */
  get thinking(): boolean {
    return this.inThink;
  }

  /** Feed a streamed chunk; returns the VISIBLE text (reasoning removed) to append to the transcript. */
  feed(chunk: string): string {
    this.buf += chunk;
    let visible = "";
    for (;;) {
      if (this.inThink) {
        const idx = this.buf.indexOf(CLOSE);
        if (idx >= 0) {
          this.reasoningChars += idx;
          this.buf = this.buf.slice(idx + CLOSE.length);
          this.inThink = false;
          continue;
        }
        // no close yet — count everything except a possible partial close tag at the tail
        const safe = this.buf.length - (CLOSE.length - 1);
        if (safe > 0) {
          this.reasoningChars += safe;
          this.buf = this.buf.slice(safe);
        }
        break;
      }
      const idx = this.buf.indexOf(OPEN);
      if (idx >= 0) {
        visible += this.buf.slice(0, idx);
        this.buf = this.buf.slice(idx + OPEN.length);
        this.inThink = true;
        continue;
      }
      // no open yet — emit everything except a possible partial open tag at the tail
      const safe = this.buf.length - (MAXTAG - 1);
      if (safe > 0) {
        visible += this.buf.slice(0, safe);
        this.buf = this.buf.slice(safe);
      }
      break;
    }
    return visible;
  }

  /** End of stream: return any buffered text that turned out NOT to be a tag (visible only when not in a think block). */
  flush(): string {
    if (this.inThink) {
      this.reasoningChars += this.buf.length;
      this.buf = "";
      return "";
    }
    const rest = this.buf;
    this.buf = "";
    return rest;
  }
}

/** Rough token estimate for a reasoning block (≈ 4 chars/token). */
export function reasoningTokens(chars: number): number {
  return Math.round(chars / 4);
}

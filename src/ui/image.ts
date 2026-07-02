// Inline image display via terminal graphics protocols (best-effort, terminal-dependent). Two widely-supported
// protocols, both zero-dep: iTerm2's OSC 1337 File= (also WezTerm) and kitty's APC _G. We only emit these when the
// terminal advertises support (imageProtocol); elsewhere the caller falls back to just printing the path. The
// sequence BUILDERS + detection are pure/testable; reading the file bytes is thin I/O left to the caller.

const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".apng", ".tiff"]);

/** Does this path have an image extension? */
export function isImagePath(p: string): boolean {
  const m = /\.[A-Za-z0-9]+$/.exec(p.trim());
  return m ? IMG_EXT.has(m[0].toLowerCase()) : false;
}

export type ImageProtocol = "iterm2" | "kitty";

/** Detect the terminal's inline-image protocol from env, or null when none is known to work. Pure → testable. */
export function imageProtocol(env: Record<string, string | undefined>): ImageProtocol | null {
  if (env.KITTY_WINDOW_ID || (env.TERM ?? "").includes("kitty")) return "kitty";
  if (env.TERM_PROGRAM === "iTerm.app" || env.TERM_PROGRAM === "WezTerm") return "iterm2";
  return null;
}

/** iTerm2 / WezTerm inline image (OSC 1337). `base64` is the raw file, base64-encoded. */
export function iterm2ImageSeq(base64: string, opts: { name?: string; width?: string; height?: string } = {}): string {
  const args = ["inline=1"];
  if (opts.name) args.push(`name=${Buffer.from(opts.name).toString("base64")}`);
  if (opts.width) args.push(`width=${opts.width}`);
  if (opts.height) args.push(`height=${opts.height}`);
  return `\x1b]1337;File=${args.join(";")}:${base64}\x07`;
}

/** kitty graphics protocol, single chunk (a=T transmit+display, f=100 = PNG). `base64` is the raw file, base64. */
export function kittyImageSeq(base64: string): string {
  return `\x1b_Ga=T,f=100;${base64}\x1b\\`;
}

/** Build the right sequence for the detected protocol. */
export function inlineImageSeq(protocol: ImageProtocol, base64: string, name?: string): string {
  return protocol === "kitty" ? kittyImageSeq(base64) : iterm2ImageSeq(base64, { name });
}

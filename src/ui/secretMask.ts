// Secret detection for pasted text: when a paste carries an API key/token, the composer should show a masked
// placeholder instead of echoing the secret into the terminal (scrollback is forever). Two-layer detection, the
// standard secret-scanner recipe: (1) shape regexes for well-known token formats, (2) a Shannon-entropy fallback for
// long unbroken base64/hex runs near credential-ish context words. Detection only — the caller decides the UX
// (mask display; the REAL text is still what gets submitted). Pure → unit-testable.

const SHAPES: RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_)
  /\bsk-[A-Za-z0-9_-]{20,}\b/, // sk-prefixed model-provider secret keys (sk-..., sk-proj-...)
  /\bgsk_[A-Za-z0-9]{20,}\b/, // Groq API key (field-caught: typed one echoed plainly — gsk_ was missing here)
  /\bhf_[A-Za-z0-9]{20,}\b/, // Hugging Face token
  /\bcsk-[A-Za-z0-9]{20,}\b/, // Cerebras API key
  /\bnvapi-[A-Za-z0-9_-]{20,}\b/, // NVIDIA API key
  /\bpplx-[A-Za-z0-9]{20,}\b/, // Perplexity API key
  /\b[sr]k_live_[A-Za-z0-9]{16,}\b/, // Stripe live keys
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google API key
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/, // JWT (three dot-joined b64url segments)
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private key block
  /\bglpat-[A-Za-z0-9_-]{20,}\b/, // GitLab PAT
];

// A bare "key"/"api" nearby counts as context too — "ye ek key h <token>" is exactly how keys get typed in chat,
// and over-masking is harmless (display-only; the real text still submits).
const CONTEXT_RE = /(api[_-]?key|\bkey\b|\bapi\b|secret|token|password|passwd|credential|authorization|bearer)/i;
const CANDIDATE_RE = /\b[A-Za-z0-9+/_=-]{24,}\b/g;

/** Shannon entropy in bits/char. Random base64 ≈ 4.7+; prose sits ≈ 3.2. */
export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Does this text contain something that looks like a secret? (shape match, or high-entropy run + context word)
 *  Hex-only runs cap out near 4.0 bits mathematically, so long hex (48+, i.e. beyond a 40-char git SHA) gets its
 *  own lower bar. Over-masking a fake token is harmless — masking is display-only; the real text still submits. */
export function looksLikeSecret(text: string): boolean {
  for (const re of SHAPES) if (re.test(text)) return true;
  if (!CONTEXT_RE.test(text)) return false;
  for (const m of text.match(CANDIDATE_RE) ?? []) {
    if (/^[0-9a-fA-F]{48,}$/.test(m)) {
      if (shannonEntropy(m) >= 3.0) return true; // hex credential (sha256-length keys); git SHA-40 stays unmasked
    } else if (shannonEntropy(m) >= 4.0) {
      return true;
    }
  }
  return false;
}

/** Display mask for a secret-bearing paste: keeps only a short head+tail for recognition. */
export function maskSecretPreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const head = flat.slice(0, 6);
  const tail = flat.slice(-4);
  return `${head}…${"*".repeat(8)}…${tail}`;
}

/**
 * Mask only the secret TOKENS inside mixed text, leaving the surrounding words readable — for display surfaces
 * that show user text back (the submitted `❯` echo, auto-generated session titles, queue acknowledgements,
 * transcript replays). Display-only, like everything in this module: the real text still goes to the model.
 */
export function maskSecrets(text: string): string {
  let out = text;
  for (const re of SHAPES) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), (m) => maskSecretPreview(m));
  if (CONTEXT_RE.test(out)) {
    out = out.replace(CANDIDATE_RE, (m) => {
      const hexish = /^[0-9a-fA-F]{48,}$/.test(m);
      const secretish = hexish ? shannonEntropy(m) >= 3.0 : shannonEntropy(m) >= 4.0;
      return secretish ? maskSecretPreview(m) : m;
    });
  }
  return out;
}

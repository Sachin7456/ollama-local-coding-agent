// SSRF guard for the web tools — parse + statically validate a URL, and classify a RESOLVED IP against
// private/reserved ranges. Zero-dep (node:net for IP parsing). DNS resolution + IP-pinning live in httpFetch.ts; this
// module stays PURE so it unit-tests without a network. Ref: OWASP SSRF Prevention Cheat Sheet.
//
// The correct defense is resolve-then-check-the-RESOLVED-IP (encodings/IPv6 normalize on resolution) + pin that IP for
// the connection (defeats DNS-rebinding TOCTOU). A regex/`startsWith` URL check is NOT enough (LangChain CVE class).

import net from "node:net";

const MAX_URL_LEN = 2048;
const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
// Ports are NOT restricted: the resolve-then-check IP-range block is the real SSRF defense (an internal service on an
// odd port sits on a private IP, already blocked). Pinning to 80/443 would only break legit non-standard-port targets
// (dev servers on :3000, APIs on :8080) for marginal gain.

export interface UrlCheck {
  ok: boolean;
  url?: URL;
  reason?: string;
}

/** Parse + statically validate a fetch URL (no DNS yet): http(s) only, no embedded creds, has a host, not over-long. */
export function validateUrl(raw: string): UrlCheck {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "empty URL" };
  if (raw.length > MAX_URL_LEN) return { ok: false, reason: `URL too long (>${MAX_URL_LEN} chars)` };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "malformed URL" };
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) return { ok: false, reason: `scheme not allowed: ${url.protocol} (http/https only)` };
  if (url.username || url.password) return { ok: false, reason: "embedded credentials in URL are not allowed" };
  if (!url.hostname) return { ok: false, reason: "URL has no host" };
  return { ok: true, url };
}

// ---------------- IP-range classification (v4 + v6) ----------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const o = Number(part);
    if (o > 255) return null;
    n = n * 256 + o;
  }
  return n >>> 0;
}

function inV4(ipInt: number, cidr: string): boolean {
  const slash = cidr.indexOf("/");
  const baseInt = ipv4ToInt(cidr.slice(0, slash));
  if (baseInt === null) return false;
  const bits = Number(cidr.slice(slash + 1));
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

// Every non-public v4 block that a fetch must refuse — enumerated explicitly (don't assume "reserved" covers 0/8).
const V4_BLOCKED_CIDRS = [
  "0.0.0.0/8", //      "this host" — connecting to 0.0.0.0 reaches localhost on Linux (the "0.0.0.0-day" class)
  "10.0.0.0/8", //     RFC1918 private
  "100.64.0.0/10", //  CGNAT
  "127.0.0.0/8", //    loopback
  "169.254.0.0/16", // link-local (incl. cloud metadata 169.254.169.254)
  "172.16.0.0/12", //  RFC1918 private
  "192.0.0.0/24", //   IETF protocol assignments
  "192.168.0.0/16", // RFC1918 private
  "198.18.0.0/15", //  benchmarking
  "224.0.0.0/4", //    multicast
  "240.0.0.0/4", //    reserved (incl. 255.255.255.255 broadcast)
];

function isBlockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true; // unparseable → block (fail-safe)
  return V4_BLOCKED_CIDRS.some((cidr) => inV4(n, cidr));
}

function isBlockedV6(ip: string): boolean {
  const low = ip.toLowerCase().split("%")[0]; // drop any zone id
  if (low === "::1" || low === "::") return true; // loopback / unspecified
  // IPv4-mapped / -embedded (::ffff:1.2.3.4 or ::1.2.3.4) → classify the embedded v4.
  const dotted = low.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if ((low.startsWith("::ffff:") || low.startsWith("::")) && dotted) return isBlockedV4(dotted[1]);
  // ::ffff:hex:hex mapped form → reconstruct the v4.
  const m = low.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (m) {
    const n = (((parseInt(m[1], 16) << 16) | parseInt(m[2], 16)) >>> 0);
    return V4_BLOCKED_CIDRS.some((cidr) => inV4(n, cidr));
  }
  // IPv6 transition addresses embed an IPv4 target that a NAT64/6to4 gateway translates to — so `64:ff9b::a9fe:a9fe`
  // (well-known NAT64 prefix) reaches 169.254.169.254 on a DNS64/NAT64 network. Block the transition prefixes outright:
  // they are essentially never a legitimate fetch target, and decoding each embedded v4 precisely is not worth the risk.
  if (/^64:ff9b:/.test(low)) return true; //  NAT64 well-known prefix 64:ff9b::/96 (+ /48)
  if (/^2002:/.test(low)) return true; //     6to4 2002::/16 (embeds a v4 in the next 32 bits)
  if (/^2001:0?:/.test(low)) return true; //  Teredo 2001:0000::/32
  if (/^fe[89abcdef]/.test(low)) return true; // fe80::/10 link-local + fec0::/10 deprecated site-local
  if (/^f[cd]/.test(low)) return true; //     fc00::/7 unique-local (ULA)
  if (/^ff/.test(low)) return true; //        ff00::/8 multicast
  return false; // a global-unicast v6 → allow (best-effort; unknown-shape handled by the caller's net.isIP gate)
}

/** Loopback (127.0.0.0/8, ::1, IPv4-mapped loopback). */
function isLoopback(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) {
    const n = ipv4ToInt(ip);
    return n !== null && inV4(n, "127.0.0.0/8");
  }
  if (kind === 6) {
    const low = ip.toLowerCase().split("%")[0];
    return low === "::1" || /^::(ffff:)?127\./.test(low) || low === "::ffff:7f00:0001";
  }
  return false;
}

/** True if `ip` is private/loopback/link-local/reserved/etc and MUST be blocked. Fail-safe: a non-IP string blocks.
 * `allowLoopback` (opt-in `QWEN_HARNESS_WEB_ALLOW_LOOPBACK`) permits loopback ONLY — RFC1918/metadata/etc stay blocked. */
export function isBlockedIp(ip: string, allowLoopback = false): boolean {
  if (allowLoopback && isLoopback(ip)) return false;
  const kind = net.isIP(ip);
  if (kind === 4) return isBlockedV4(ip);
  if (kind === 6) return isBlockedV6(ip);
  return true; // not a valid IP literal → block
}

/**
 * Resolve `host` via the INJECTED resolver and return ONE validated public IP to PIN the connection to (httpFetch
 * connects to exactly this address — defeats DNS-rebinding TOCTOU). Throws if the host is unresolvable OR if ANY
 * resolved address is blocked (fail-safe: one private answer fails the whole host, so a rebinding round can't sneak one in).
 */
export async function resolvePinnedIp(
  host: string,
  resolve: (host: string) => Promise<string[]>,
  allowLoopback = false,
): Promise<string> {
  let ips: string[];
  try {
    ips = await resolve(host);
  } catch {
    throw new Error(`cannot resolve host: ${host}`);
  }
  if (!Array.isArray(ips) || ips.length === 0) throw new Error(`no addresses for host: ${host}`);
  for (const ip of ips) {
    if (isBlockedIp(ip, allowLoopback)) throw new Error(`blocked address for ${host}: ${ip} (private/loopback/reserved)`);
  }
  return ips[0]; // pin the first validated address
}

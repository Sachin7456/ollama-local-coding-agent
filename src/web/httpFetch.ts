// The HTTP transport for web_fetch — zero-dep (node:https/http/zlib/net). Full control the global fetch can't give:
//   - IP-PINNING: connect to the pre-validated IP (custom `lookup`) so a DNS-rebinding TOCTOU can't swap in a private
//     address between our SSRF check and the socket. TLS SNI/cert still use the real hostname.
//   - MANUAL same-origin redirects: never auto-follow; a cross-host hop is bounced to the model; the scheme allowlist is
//     re-checked EACH hop.
//   - DECODED-byte cap: count bytes on the DECOMPRESSED stream and abort at the cap (a gzip bomb can't OOM us).
//   - charset: decode via TextDecoder from the declared charset (no mojibake).
// The redirect/validation loop lives in `fetchUrl` (transport injected → Tier-1 testable); the real socket is `nodeRequest`.

import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import net from "node:net";
import { validateUrl, resolvePinnedIp } from "./ssrf.ts";

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string; //     decoded + capped text
  truncated: boolean;
}
/** Low-level per-hop transport: connect to `pinnedIp`, return the decoded/capped response. Injected for tests. */
export type Requester = (url: URL, pinnedIp: string, signal: AbortSignal, maxBytes: number) => Promise<RawResponse>;

export interface FetchDeps {
  resolve: (host: string) => Promise<string[]>;
  request?: Requester;
}
export interface FetchOpts {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  allowLoopback?: boolean; // opt-in QWEN_HARNESS_WEB_ALLOW_LOOPBACK — permits fetching a local dev server (loopback only)
}
export type FetchResult =
  | { ok: true; url: string; contentType: string; text: string; truncated: boolean }
  | { ok: false; error: string }
  | { ok: false; redirect: string; error: string }; // cross-host redirect → the model must re-fetch `redirect`

const stripWww = (h: string): string => h.replace(/^www\./, "");
function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.port === b.port && stripWww(a.hostname) === stripWww(b.hostname);
}

/**
 * Fetch a URL through the full SSRF gauntlet: validate → resolve+pin → request → manual same-origin redirects. Every
 * hop re-validates + re-resolves + re-pins. A cross-host redirect returns `{redirect}` (bounced, not followed).
 */
export async function fetchUrl(rawUrl: string, deps: FetchDeps, opts: FetchOpts = {}): Promise<FetchResult> {
  const request = deps.request ?? nodeRequest;
  const maxBytes = opts.maxBytes ?? 5_000_000;
  const maxRedirects = opts.maxRedirects ?? 10;
  // A single deadline across the WHOLE redirect chain (not per-hop) — else a slowloris server can stall ~60 s on each of
  // 10 hops (~10 min). AbortSignal.timeout fires once for the entire fetch; combined with any caller signal.
  const totalMs = opts.timeoutMs ?? 60_000;
  const deadline = AbortSignal.timeout(totalMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;

  const first = validateUrl(rawUrl);
  if (!first.ok || !first.url) return { ok: false, error: first.reason ?? "invalid URL" };
  let current = first.url;

  for (let hop = 0; ; hop++) {
    let pinnedIp: string;
    try {
      pinnedIp = await resolvePinnedIp(current.hostname, deps.resolve, opts.allowLoopback);
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
    let resp: RawResponse;
    try {
      resp = await request(current, pinnedIp, signal, maxBytes);
    } catch (e) {
      return { ok: false, error: `fetch failed: ${(e as Error).message}` };
    }

    if (resp.status >= 300 && resp.status < 400 && resp.headers["location"]) {
      if (hop >= maxRedirects) return { ok: false, error: `too many redirects (>${maxRedirects})` };
      let next: URL;
      try {
        next = new URL(resp.headers["location"], current);
      } catch {
        return { ok: false, error: "malformed redirect Location" };
      }
      const v = validateUrl(next.href); // the scheme allowlist etc. re-checked on EVERY hop (a Location: file:// dies here)
      if (!v.ok) return { ok: false, error: `blocked redirect: ${v.reason}` };
      if (sameOrigin(current, next)) {
        current = next;
        continue; // follow: the next loop re-resolves + re-pins + re-validates the IP
      }
      return { ok: false, redirect: next.href, error: `cross-host redirect to ${next.href} — re-issue web_fetch on it if intended` };
    }

    if (resp.status >= 200 && resp.status < 300) {
      const ct = (resp.headers["content-type"] ?? "").toLowerCase();
      // A PRESENT but non-text content-type is rejected. A MISSING one is allowed: many legit servers omit it, and the
      // downstream tag-strip + invisible/control sanitize + byte cap bound any binary that slips through (garbage text,
      // not code execution). ponytail: rejecting empty CT would break real servers for marginal gain.
      if (ct && !/text\/html|text\/plain|application\/(json|xhtml\+xml)|\+json|\+xml/.test(ct)) {
        return { ok: false, error: `unsupported content-type: ${ct.split(";")[0]} (text/html/plain/json only)` };
      }
      return { ok: true, url: current.href, contentType: ct, text: resp.body, truncated: resp.truncated };
    }
    return { ok: false, error: `HTTP ${resp.status}` };
  }
}

// ---------------- the real socket (Tier-2 tested via a mock server) ----------------

function charsetOf(contentType: string, body: Buffer): string {
  const m = /charset=([^;\s]+)/i.exec(contentType);
  if (m) return m[1].replace(/["']/g, "");
  const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString("latin1"));
  return meta ? meta[1] : "utf-8";
}

/** GET `url` connecting to `pinnedIp` (no re-resolve), decompress, cap decoded bytes, decode by charset. Stateless:
 * no cookies, no Referer, a fixed UA; no auto-redirect (`http`/`https` don't follow by default). */
export function nodeRequest(url: URL, pinnedIp: string, signal: AbortSignal, maxBytes: number): Promise<RawResponse> {
  const mod = url.protocol === "https:" ? https : http;
  const family = net.isIP(pinnedIp) || 4;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: "GET",
        signal,
        // Pin the connection to the validated IP; TLS SNI/cert still validate against url.hostname. Node ≥20 turns on
        // autoSelectFamily, which calls lookup with `{ all: true }` and expects an ARRAY of {address,family} — a bare
        // string then reads back as `undefined` and every hostname fetch dies. Handle both call forms.
        lookup: (_h: string, o: { all?: boolean }, cb: (e: null, a: string | { address: string; family: number }[], f?: number) => void) =>
          o && o.all ? cb(null, [{ address: pinnedIp, family }]) : cb(null, pinnedIp, family),
        headers: { "user-agent": "qwen-harness-web/1.0 (+local agent)", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5", "accept-encoding": "gzip, br, identity" },
        timeout: 60_000,
      },
      (res) => {
        const enc = (res.headers["content-encoding"] ?? "").toLowerCase();
        const stream = enc.includes("br") ? res.pipe(zlib.createBrotliDecompress()) : enc.includes("gzip") || enc.includes("deflate") ? res.pipe(zlib.createUnzip()) : res;
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        let settled = false;
        // Settle EXACTLY once. On the byte cap we resolve with what we have (truncated) rather than reject — same for
        // identity and gzip bodies (previously identity rejected with ECONNRESET, losing the downloaded text). A genuine
        // premature close (server killed the socket mid-body, NOT our cap) rejects so the turn can't hang forever.
        const settle = (err?: Error): void => {
          if (settled) return;
          settled = true;
          if (err && !truncated) {
            reject(err);
            return;
          }
          const buf = Buffer.concat(chunks);
          const ct = String(res.headers["content-type"] ?? "");
          let text: string;
          try {
            text = new TextDecoder(charsetOf(ct, buf)).decode(buf);
          } catch {
            text = buf.toString("utf-8");
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers as Record<string, string>, body: text, truncated });
        };
        stream.on("data", (c: Buffer) => {
          if (settled) return;
          total += c.length;
          if (total > maxBytes) {
            truncated = true;
            req.destroy(); // abort — a decompression bomb can't grow past the cap
            settle(); //     resolve immediately with the bytes collected so far
            return;
          }
          chunks.push(c);
        });
        stream.on("end", () => settle());
        stream.on("close", () => settle()); // premature close: if not our cap, chunks are partial → rejected below via error
        stream.on("error", (e: Error) => settle(e)); // decompressor error after our destroy is expected (truncated → resolve)
        res.on("error", (e: Error) => settle(e)); //   socket error not piped to the decompressor stream
        res.on("aborted", () => settle(new Error("connection closed prematurely")));
      },
    );
    req.on("error", (e) => (signal.aborted ? reject(new Error("request aborted (timed out or cancelled)")) : reject(e)));
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.end();
  });
}

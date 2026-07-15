// The keyed web_search backend — a tiny SSRF-checked POST client, separate from web_fetch's GET-only nodeRequest.
// GENERIC + pluggable: point QWEN_HARNESS_SEARCH_URL at ANY endpoint that returns a Tavily-compatible
// { results: [{ title, url, content }] } JSON, with QWEN_HARNESS_SEARCH_KEY as the bearer token. No provider bundled.
// The backend URL is validated + its host is resolved-and-pinned (reusing ssrf.ts) so a mis-set internal URL can't hit
// a metadata service. Transport is injected (`request`) so the tool is Tier-1 testable with no network.

import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import net from "node:net";
import { lookup } from "node:dns/promises";
import { validateUrl, resolvePinnedIp } from "./ssrf.ts";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  date?: string;
}

export interface SearchConfig {
  url: string;
  key: string;
  /** "tavily" = POST JSON + bearer key (default). "searxng" = GET `?q=&format=json`, keyless (public/self-hosted SearXNG). */
  mode: "tavily" | "searxng";
}

/** Backend from env; null (→ the tool reports "not configured"). tavily needs BOTH url + key; searxng needs only a url. */
export function readSearchConfig(env: NodeJS.ProcessEnv = process.env): SearchConfig | null {
  const url = (env.QWEN_HARNESS_SEARCH_URL ?? "").trim();
  const key = (env.QWEN_HARNESS_SEARCH_KEY ?? "").trim();
  const mode = (env.QWEN_HARNESS_SEARCH_MODE ?? "").trim().toLowerCase() === "searxng" ? "searxng" : "tavily";
  if (!url) return null;
  if (mode === "tavily" && !key) return null; // a keyed backend needs its key
  return { url, key, mode };
}

/** A raw request → { status, body }; connects to `pinnedIp` (no re-resolve). Injected in tests. */
export type SearchRequest = (url: URL, pinnedIp: string, init: { method: string; headers: Record<string, string>; body?: string }, signal: AbortSignal, maxBytes: number) => Promise<{ status: number; body: string }>;

export interface SearchDeps {
  resolve?: (host: string) => Promise<string[]>;
  request?: SearchRequest;
  config?: SearchConfig | null;
  maxResults?: number;
  allowLoopback?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

async function defaultResolve(host: string): Promise<string[]> {
  const all = await lookup(host, { all: true });
  return all.map((a) => a.address);
}

/** Parse a Tavily-compatible response ({results:[{title,url,content}]}) — tolerant of `snippet`/`date` aliases. */
function parseResults(json: unknown, cap: number): SearchResult[] {
  const results = json && typeof json === "object" ? (json as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) return [];
  const out: SearchResult[] = [];
  for (const r of results) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const url = typeof row.url === "string" ? row.url : "";
    if (!url) continue;
    out.push({
      title: typeof row.title === "string" ? row.title : url,
      url,
      snippet: typeof row.content === "string" ? row.content : typeof row.snippet === "string" ? row.snippet : "",
      date: typeof row.published_date === "string" ? row.published_date : typeof row.date === "string" ? row.date : undefined,
    });
  }
  return out.slice(0, cap);
}

/** Query the configured backend (validated + SSRF-pinned) and return parsed results. Throws on any error. tavily = POST
 * JSON + bearer; searxng = GET `?q=&format=json` (keyless). */
export async function runSearch(query: string, deps: SearchDeps = {}): Promise<SearchResult[]> {
  const config = deps.config ?? readSearchConfig();
  if (!config) throw new Error("no search backend configured");
  const resolve = deps.resolve ?? defaultResolve;
  const request = deps.request ?? nodeJsonRequest;
  const cap = deps.maxResults ?? 5;

  // Build the endpoint URL + request init per backend mode.
  let endpoint: string;
  let init: { method: string; headers: Record<string, string>; body?: string };
  if (config.mode === "searxng") {
    let u: URL;
    try {
      u = new URL(config.url);
    } catch {
      throw new Error("invalid search backend URL: malformed");
    }
    u.searchParams.set("q", query);
    u.searchParams.set("format", "json");
    endpoint = u.href;
    init = { method: "GET", headers: { accept: "application/json", "accept-encoding": "gzip, br, identity" } };
  } else {
    endpoint = config.url;
    // Send the key BOTH as a bearer header AND an `api_key` body field so any Tavily-compatible endpoint works.
    init = {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.key}`, accept: "application/json", "accept-encoding": "gzip, br, identity" },
      body: JSON.stringify({ query, max_results: cap, api_key: config.key }),
    };
  }

  const v = validateUrl(endpoint);
  if (!v.ok || !v.url) throw new Error(`invalid search backend URL: ${v.reason ?? "malformed"}`);
  const pinnedIp = await resolvePinnedIp(v.url.hostname, resolve, deps.allowLoopback); // throws if internal/unresolvable
  const signal = AbortSignal.timeout(deps.timeoutMs ?? 30_000);
  const res = await request(v.url, pinnedIp, init, signal, deps.maxBytes ?? 2_000_000);
  if (res.status < 200 || res.status >= 300) throw new Error(`search backend HTTP ${res.status}`);
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new Error("search backend returned non-JSON");
  }
  return parseResults(json, cap);
}

/** The real socket (GET or POST per `init`): pin to `pinnedIp`, decompress, cap decoded bytes, settle once. No redirect-follow. */
export function nodeJsonRequest(url: URL, pinnedIp: string, init: { method: string; headers: Record<string, string>; body?: string }, signal: AbortSignal, maxBytes: number): Promise<{ status: number; body: string }> {
  const mod = url.protocol === "https:" ? https : http;
  const family = net.isIP(pinnedIp) || 4;
  const headers: Record<string, string> = { ...init.headers, "user-agent": "qwen-harness-web/1.0 (+local agent)" };
  if (init.body != null) headers["content-length"] = Buffer.byteLength(init.body).toString();
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: init.method,
        signal,
        lookup: (_h: string, o: { all?: boolean }, cb: (e: null, a: string | { address: string; family: number }[], f?: number) => void) =>
          o && o.all ? cb(null, [{ address: pinnedIp, family }]) : cb(null, pinnedIp, family),
        headers,
        timeout: 30_000,
      },
      (res) => {
        const enc = (res.headers["content-encoding"] ?? "").toLowerCase();
        const stream = enc.includes("br") ? res.pipe(zlib.createBrotliDecompress()) : enc.includes("gzip") || enc.includes("deflate") ? res.pipe(zlib.createUnzip()) : res;
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        let settled = false;
        const settle = (err?: Error): void => {
          if (settled) return;
          settled = true;
          if (err && !truncated) {
            reject(err);
            return;
          }
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf-8") });
        };
        stream.on("data", (c: Buffer) => {
          if (settled) return;
          total += c.length;
          if (total > maxBytes) {
            truncated = true;
            req.destroy();
            settle();
            return;
          }
          chunks.push(c);
        });
        stream.on("end", () => settle());
        stream.on("close", () => settle());
        stream.on("error", (e: Error) => settle(e));
        res.on("error", (e: Error) => settle(e));
        res.on("aborted", () => settle(new Error("connection closed prematurely")));
      },
    );
    req.on("error", (e) => (signal.aborted ? reject(new Error("search request aborted (timed out or cancelled)")) : reject(e)));
    req.on("timeout", () => req.destroy(new Error("search request timed out")));
    if (init.body != null) req.write(init.body);
    req.end();
  });
}

// Auto-tests: the fetch gauntlet (SSRF resolve+pin, manual same-origin redirects, content-type). The transport is
// INJECTED so no real socket is used; the real node socket is exercised by the Tier-2 mock-HTTP E2E.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchUrl, type RawResponse } from "../src/web/httpFetch.ts";

const PUBLIC = async () => ["93.184.216.34"];
const resp = (status: number, headers: Record<string, string>, body = ""): RawResponse => ({ status, headers, body, truncated: false });
/** A fake transport keyed by URL.href; default 200 text/html. */
function fakeRequest(map: Record<string, RawResponse>) {
  return async (url: URL) => map[url.href] ?? resp(200, { "content-type": "text/html" }, "<p>default</p>");
}

test("fetchUrl: a 200 text/html page returns its text", async () => {
  const r = await fetchUrl("https://example.com/a", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/a": resp(200, { "content-type": "text/html; charset=utf-8" }, "<p>hi</p>"),
  }) });
  assert.equal(r.ok, true);
  assert.equal((r as { text: string }).text, "<p>hi</p>");
});

test("fetchUrl: a host resolving to a private IP is blocked (SSRF)", async () => {
  const r = await fetchUrl("https://intranet.example.com/", { resolve: async () => ["127.0.0.1"], request: fakeRequest({}) });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /blocked address/);
});

test("fetchUrl: an unsupported content-type is refused", async () => {
  const r = await fetchUrl("https://example.com/x", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/x": resp(200, { "content-type": "image/png" }, "..."),
  }) });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /unsupported content-type/);
});

test("fetchUrl: a SAME-origin redirect is followed to the final page", async () => {
  const r = await fetchUrl("https://example.com/old", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/old": resp(301, { location: "https://example.com/new", "content-type": "text/html" }),
    "https://example.com/new": resp(200, { "content-type": "text/html" }, "<p>moved</p>"),
  }) });
  assert.equal(r.ok, true);
  assert.equal((r as { url: string }).url, "https://example.com/new");
  assert.equal((r as { text: string }).text, "<p>moved</p>");
});

test("fetchUrl: a CROSS-host redirect is BOUNCED to the model, not followed", async () => {
  const r = await fetchUrl("https://example.com/go", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/go": resp(302, { location: "https://other.com/landing", "content-type": "text/html" }),
  }) });
  assert.equal(r.ok, false);
  assert.equal((r as { redirect: string }).redirect, "https://other.com/landing");
});

test("fetchUrl: a redirect to a non-http(s) scheme is blocked at the hop", async () => {
  const r = await fetchUrl("https://example.com/evil", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/evil": resp(301, { location: "file:///etc/passwd", "content-type": "text/html" }),
  }) });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /blocked redirect/);
});

test("fetchUrl: a redirect loop is bounded by the hop cap", async () => {
  let n = 0;
  const req = async (url: URL) => resp(301, { location: `https://example.com/r${n++}`, "content-type": "text/html" });
  const r = await fetchUrl("https://example.com/start", { resolve: PUBLIC, request: req }, { maxRedirects: 3 });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /too many redirects/);
});

test("fetchUrl: a non-2xx/3xx status surfaces as an error", async () => {
  const r = await fetchUrl("https://example.com/missing", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/missing": resp(404, { "content-type": "text/html" }),
  }) });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /HTTP 404/);
});

test("fetchUrl: the transport connects to the PINNED resolved IP, not the hostname (the rebinding defense)", async () => {
  let seenPin = "";
  const req = async (_u: URL, pinnedIp: string): Promise<RawResponse> => {
    seenPin = pinnedIp;
    return resp(200, { "content-type": "text/html" }, "<p>ok</p>");
  };
  await fetchUrl("https://example.com/a", { resolve: async () => ["93.184.216.34", "93.184.216.35"], request: req });
  assert.equal(seenPin, "93.184.216.34", "pins the FIRST validated address, connecting there instead of re-resolving");
});

test("fetchUrl: a same-origin redirect RE-RESOLVES + RE-PINS each hop (a rebind between hops is caught)", async () => {
  let calls = 0;
  const resolve = async (): Promise<string[]> => (++calls === 1 ? ["93.184.216.34"] : ["169.254.169.254"]);
  const r = await fetchUrl("https://example.com/a", { resolve, request: fakeRequest({
    "https://example.com/a": resp(301, { location: "https://example.com/b", "content-type": "text/html" }),
    "https://example.com/b": resp(200, { "content-type": "text/html" }, "<p>b</p>"),
  }) });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /blocked address/);
  assert.equal(calls, 2, "re-resolved on the second hop (did not reuse hop-0's pin)");
});

test("fetchUrl: a scheme-DOWNGRADE or port-CHANGE redirect is cross-origin (bounced); a www. hop is followed", async () => {
  const down = await fetchUrl("https://example.com/a", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/a": resp(301, { location: "http://example.com/b", "content-type": "text/html" }),
  }) });
  assert.equal((down as { redirect: string }).redirect, "http://example.com/b", "https→http is NOT silently followed");

  const port = await fetchUrl("https://example.com/a", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/a": resp(301, { location: "https://example.com:8443/b", "content-type": "text/html" }),
  }) });
  assert.equal((port as { redirect: string }).redirect, "https://example.com:8443/b", "a port change is cross-origin");

  const www = await fetchUrl("https://example.com/a", { resolve: PUBLIC, request: fakeRequest({
    "https://example.com/a": resp(301, { location: "https://www.example.com/b", "content-type": "text/html" }),
    "https://www.example.com/b": resp(200, { "content-type": "text/html" }, "<p>w</p>"),
  }) });
  assert.equal(www.ok, true, "www. is the same origin — followed");
});

test("fetchUrl: the transport's truncated flag propagates to the result (byte-cap surfacing)", async () => {
  const r = await fetchUrl("https://example.com/big", { resolve: PUBLIC, request: async (): Promise<RawResponse> => ({
    status: 200, headers: { "content-type": "text/html" }, body: "<p>partial</p>", truncated: true,
  }) });
  assert.equal(r.ok, true);
  assert.equal((r as { truncated: boolean }).truncated, true);
});

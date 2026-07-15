// Auto-tests: the keyed web_search backend transport. Resolver + request injected — no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runSearch, readSearchConfig } from "../src/web/searchBackend.ts";

test("readSearchConfig: tavily needs url + key; searxng needs only a url (keyless)", () => {
  assert.equal(readSearchConfig({ QWEN_HARNESS_SEARCH_URL: "https://s/", QWEN_HARNESS_SEARCH_KEY: "" }), null, "tavily w/o key → null");
  assert.equal(readSearchConfig({ QWEN_HARNESS_SEARCH_URL: "", QWEN_HARNESS_SEARCH_KEY: "k" }), null, "no url → null");
  assert.deepEqual(readSearchConfig({ QWEN_HARNESS_SEARCH_URL: "https://s/", QWEN_HARNESS_SEARCH_KEY: "k" }), { url: "https://s/", key: "k", mode: "tavily" });
  assert.deepEqual(readSearchConfig({ QWEN_HARNESS_SEARCH_URL: "https://searx.example/search", QWEN_HARNESS_SEARCH_MODE: "searxng" }), { url: "https://searx.example/search", key: "", mode: "searxng" }, "searxng needs no key");
});

test("runSearch(searxng): GETs `?q=&format=json` (no auth, no body) and parses the same result shape", async () => {
  let seen: { method: string; href: string; hasAuth: boolean; hasBody: boolean } | null = null;
  const request = async (url: URL, _ip: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> => {
    seen = { method: init.method, href: url.href, hasAuth: "authorization" in init.headers, hasBody: init.body != null };
    return { status: 200, body: JSON.stringify({ results: [{ title: "T", url: "https://a.com/", content: "c" }] }) };
  };
  const r = await runSearch("rust http", { config: { url: "https://searx.example/search", key: "", mode: "searxng" }, resolve: async () => ["1.2.3.4"], request });
  assert.equal(seen.method, "GET");
  assert.match(seen.href, /[?&]q=rust\+http/);
  assert.match(seen.href, /[?&]format=json/);
  assert.equal(seen.hasAuth, false, "searxng is keyless — no Authorization header");
  assert.equal(seen.hasBody, false, "GET carries no body");
  assert.equal(r[0].title, "T");
});

test("runSearch: unconfigured backend throws 'no search backend configured'", async () => {
  await assert.rejects(runSearch("x", { config: null }), /no search backend configured/);
});

test("runSearch: SSRF-blocks a backend resolving to a private/loopback IP", async () => {
  await assert.rejects(
    runSearch("x", { config: { url: "https://internal.example/", key: "k" }, resolve: async () => ["127.0.0.1"] }),
    /blocked address/,
  );
  await assert.rejects(
    runSearch("x", { config: { url: "https://meta.example/", key: "k" }, resolve: async () => ["169.254.169.254"] }),
    /blocked address/,
  );
});

test("runSearch: rejects a non-http(s) backend URL", async () => {
  await assert.rejects(
    runSearch("x", { config: { url: "file:///etc/passwd", key: "k" }, resolve: async () => ["1.2.3.4"] }),
    /invalid search backend URL/,
  );
});

test("runSearch: parses a Tavily-compatible response (title/url/content); drops url-less rows; title defaults to url", async () => {
  const request = async (): Promise<{ status: number; body: string }> => ({
    status: 200,
    body: JSON.stringify({ results: [
      { title: "A", url: "https://a.com/", content: "snippet a", published_date: "2026-01-02" },
      { url: "https://b.com/" }, //           no title → defaults to url; no content → ""
      { title: "orphan" }, //                 no url → dropped
    ] }),
  });
  const r = await runSearch("q", { config: { url: "https://pub.example/", key: "k" }, resolve: async () => ["1.2.3.4"], request, maxResults: 5 });
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { title: "A", url: "https://a.com/", snippet: "snippet a", date: "2026-01-02" });
  assert.equal(r[1].title, "https://b.com/");
  assert.equal(r[1].snippet, "");
});

test("runSearch: a non-JSON body on a 2xx errors cleanly (not a crash)", async () => {
  await assert.rejects(
    runSearch("q", { config: { url: "https://pub.example/", key: "k" }, resolve: async () => ["1.2.3.4"], request: async () => ({ status: 200, body: "<html>not json</html>" }) }),
    /non-JSON/,
  );
});

test("parseResults: snippet/date aliases are honored (not only content/published_date)", async () => {
  const request = async (): Promise<{ status: number; body: string }> => ({ status: 200, body: JSON.stringify({ results: [{ url: "https://a.com/", snippet: "S", date: "D" }] }) });
  const r = await runSearch("q", { config: { url: "https://pub.example/", key: "k" }, resolve: async () => ["1.2.3.4"], request });
  assert.equal(r[0].snippet, "S");
  assert.equal(r[0].date, "D");
});

test("runSearch: honors maxResults cap + surfaces a non-2xx backend status", async () => {
  const many = { status: 200, body: JSON.stringify({ results: Array.from({ length: 9 }, (_, i) => ({ title: `t${i}`, url: `https://x.com/${i}` })) }) };
  const capped = await runSearch("q", { config: { url: "https://pub.example/", key: "k" }, resolve: async () => ["1.2.3.4"], request: async () => many, maxResults: 3 });
  assert.equal(capped.length, 3);
  await assert.rejects(
    runSearch("q", { config: { url: "https://pub.example/", key: "k" }, resolve: async () => ["1.2.3.4"], request: async () => ({ status: 403, body: "nope" }) }),
    /HTTP 403/,
  );
});

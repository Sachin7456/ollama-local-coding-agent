// Auto-tests: the SSRF guard (URL validation + resolved-IP classification + pinned resolve). Zero-dep, no network —
// the resolver is injected.

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateUrl, isBlockedIp, resolvePinnedIp } from "../src/web/ssrf.ts";

test("validateUrl: accepts http/https on any port (ports are NOT restricted — the resolved-IP block is the SSRF defense)", () => {
  assert.equal(validateUrl("https://example.com/a").ok, true);
  assert.equal(validateUrl("http://example.com").ok, true);
  assert.equal(validateUrl("https://example.com:443/x").ok, true);
  assert.equal(validateUrl("http://example.com:8080/x").ok, true); // odd port allowed (internal svc on it sits on a blocked IP)
  assert.equal(validateUrl("http://dev.example.com:3000/").ok, true);
});

test("validateUrl: rejects non-http(s) schemes, embedded creds, over-long, malformed, hostless", () => {
  for (const bad of ["file:///etc/passwd", "gopher://x/", "ftp://x/", "javascript:alert(1)"]) {
    assert.equal(validateUrl(bad).ok, false, bad);
  }
  assert.equal(validateUrl("https://user:pass@example.com/").ok, false); // embedded creds
  assert.equal(validateUrl("not a url").ok, false); //                     malformed
  assert.equal(validateUrl("https://x.com/" + "a".repeat(3000)).ok, false); // over-long
});

test("isBlockedIp: blocks every private/reserved v4 range (incl. 0.0.0.0, metadata, CGNAT, 192.0.0.0/24, 198.18/15)", () => {
  for (const ip of [
    "127.0.0.1", "127.9.9.9", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "0.1.2.3", "192.0.0.1", "198.18.0.1", "198.19.255.255",
    "224.0.0.1", "255.255.255.255",
  ]) {
    assert.equal(isBlockedIp(ip), true, `must block ${ip}`);
  }
});

test("isBlockedIp: allows real public v4", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1"]) {
    assert.equal(isBlockedIp(ip), false, `must allow ${ip}`);
  }
});

test("isBlockedIp: v6 loopback/link-local/ULA/multicast/IPv4-mapped blocked; global v6 allowed", () => {
  for (const ip of ["::1", "::", "fe80::1", "febf::1", "fc00::1", "fd12:3456::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:0001"]) {
    assert.equal(isBlockedIp(ip), true, `must block ${ip}`);
  }
  assert.equal(isBlockedIp("2606:4700:4700::1111"), false); // cloudflare public v6
  assert.equal(isBlockedIp("2001:4860:4860::8888"), false); // google public v6
  assert.equal(isBlockedIp("::ffff:8.8.8.8"), false); //      mapped public v4
});

test("isBlockedIp: v6 transition addresses (NAT64/6to4/Teredo) + site-local + IPv4-compat blocked", () => {
  for (const ip of [
    "64:ff9b::a9fe:a9fe", // NAT64-embedded 169.254.169.254 (metadata) — reachable via a DNS64/NAT64 gateway
    "64:ff9b::a00:5", //     NAT64-embedded 10.0.0.5
    "2002:7f00:1::", //      6to4-embedded 127.0.0.1
    "2001:0:53aa:64c:0:0:0:0", // Teredo 2001:0000::/32
    "2001::1", //            Teredo compressed
    "fec0::1", //            deprecated site-local (fec0::/10)
    "::127.0.0.1", //        IPv4-compatible loopback (no ::ffff:)
  ]) {
    assert.equal(isBlockedIp(ip), true, `must block ${ip}`);
  }
  // Must NOT over-block real public v6 that merely starts with 2001: (Google/docs live at 2001:4860:, 2001:db8:).
  assert.equal(isBlockedIp("2001:4860:4860::8888"), false, "google 2001:4860 stays allowed");
});

test("isBlockedIp: a non-IP string is blocked (fail-safe)", () => {
  assert.equal(isBlockedIp("not-an-ip"), true);
  assert.equal(isBlockedIp(""), true);
});

test("isBlockedIp: allowLoopback permits ONLY loopback — RFC1918/metadata stay blocked", () => {
  assert.equal(isBlockedIp("127.0.0.1", true), false);
  assert.equal(isBlockedIp("::1", true), false);
  assert.equal(isBlockedIp("10.0.0.1", true), true, "RFC1918 still blocked with allowLoopback");
  assert.equal(isBlockedIp("169.254.169.254", true), true, "cloud metadata still blocked");
  assert.equal(isBlockedIp("127.0.0.1", false), true, "default (no loopback allowance) still blocks it");
});

test("resolvePinnedIp: returns the first validated public IP to pin", async () => {
  const ip = await resolvePinnedIp("example.com", async () => ["93.184.216.34", "93.184.216.35"]);
  assert.equal(ip, "93.184.216.34");
});

test("resolvePinnedIp: ANY private answer fails the whole host (rebinding round can't sneak one in)", async () => {
  await assert.rejects(resolvePinnedIp("evil.com", async () => ["127.0.0.1"]), /blocked address/);
  await assert.rejects(resolvePinnedIp("evil.com", async () => ["93.184.216.34", "169.254.169.254"]), /blocked address/);
});

test("resolvePinnedIp: unresolvable / empty host throws", async () => {
  await assert.rejects(resolvePinnedIp("nope.invalid", async () => { throw new Error("ENOTFOUND"); }), /cannot resolve/);
  await assert.rejects(resolvePinnedIp("empty.com", async () => []), /no addresses/);
});

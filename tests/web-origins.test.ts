// Auto-tests: URL-origin tracking (canonical match + tiers) + the two-counter fetch budget.

import { test } from "node:test";
import assert from "node:assert/strict";
import { WebOrigins } from "../src/web/origins.ts";

test("origins: only URLs that appeared in context are 'seen' (canonical, not raw-string)", () => {
  const p = new WebOrigins();
  p.add("https://example.com/a", "user");
  assert.equal(p.originOf("https://example.com/a").seen, true);
  assert.equal(p.originOf("https://example.com:443/a").seen, true, "default port is canonically equal");
  assert.equal(p.originOf("https://example.com/a#frag").seen, false, "a different canonical form is NOT seen");
  assert.equal(p.originOf("https://attacker.com/?data=secret").seen, false, "a model-invented URL is rejected");
});

test("origins: tier is tracked and upgrades (page < search < user)", () => {
  const p = new WebOrigins();
  p.add("https://x.com/p", "page");
  assert.equal(p.originOf("https://x.com/p").tier, "page");
  p.add("https://x.com/p", "user"); // re-seen from the user → upgrade
  assert.equal(p.originOf("https://x.com/p").tier, "user");
  p.add("https://x.com/p", "search"); // weaker → no downgrade
  assert.equal(p.originOf("https://x.com/p").tier, "user");
});

test("budget: a flat per-turn cap catches a same-domain byte-drip", () => {
  const p = new WebOrigins({ maxFetchesPerTurn: 3, maxNewDomainsPerTurn: 99 });
  p.startTurn();
  for (let i = 0; i < 3; i++) {
    assert.equal(p.budgetCheck("attacker.com").ok, true);
    p.recordFetch("attacker.com"); // all same domain
  }
  assert.equal(p.budgetCheck("attacker.com").ok, false, "4th same-domain fetch is over the flat cap");
});

test("budget: a distinct-new-domain cap catches the subdomain-menu variant", () => {
  const p = new WebOrigins({ maxFetchesPerTurn: 99, maxNewDomainsPerTurn: 2 });
  p.startTurn();
  p.recordFetch("00.attacker.com");
  p.recordFetch("01.attacker.com");
  assert.equal(p.budgetCheck("02.attacker.com").ok, false, "3rd first-contact domain is over the new-domain cap");
  assert.equal(p.budgetCheck("00.attacker.com").ok, true, "an already-fetched domain is still allowed");
});

test("budget: startTurn resets both counters", () => {
  const p = new WebOrigins({ maxFetchesPerTurn: 1, maxNewDomainsPerTurn: 1 });
  p.startTurn();
  p.recordFetch("a.com");
  assert.equal(p.budgetCheck("b.com").ok, false);
  p.startTurn();
  assert.equal(p.budgetCheck("b.com").ok, true, "new turn → fresh budget");
});

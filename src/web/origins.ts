// URL-origin tracking + fetch-budget for the web tools. The single most important exfiltration control: web_fetch may
// fetch ONLY a URL that already appeared in context (user input / a prior search result / a fetched page's links) — the
// model cannot CONSTRUCT a URL, which blocks URL-path + DNS-hostname exfiltration. It does NOT block SELECTION among
// attacker-supplied links (a menu byte-drip) — that residual is rate-limited by the two-counter budget + the permission
// ask + tiered trust. Pure + zero-dep; unit-testable.

export type UrlTier = "user" | "search" | "page"; // strongest → weakest trust
const TIER_RANK: Record<UrlTier, number> = { user: 3, search: 2, page: 1 };

export interface OriginOpts {
  maxFetchesPerTurn?: number; //     flat cap — catches a same-domain byte-drip (attacker.com/00…/ff)
  maxNewDomainsPerTurn?: number; //  distinct first-contact domains — catches the subdomain-menu variant
}

export class WebOrigins {
  private seen = new Map<string, UrlTier>(); // canonical href → strongest tier it was seen at
  private knownDomains = new Set<string>(); //  domains fetched at least once this SESSION
  private fetchesThisTurn = 0;
  private newDomainsThisTurn = 0;
  private readonly maxFetches: number;
  private readonly maxNewDomains: number;

  constructor(opts: OriginOpts = {}) {
    this.maxFetches = opts.maxFetchesPerTurn ?? 20;
    this.maxNewDomains = opts.maxNewDomainsPerTurn ?? 10;
  }

  private static canon(url: string): string | null {
    try {
      return new URL(url).href; // canonical form: default-port/trailing-slash/percent-case/punycode normalized
    } catch {
      return null;
    }
  }

  /** Record that a URL appeared in context at `tier` (upgrades to a stronger tier if re-seen). */
  add(url: string, tier: UrlTier): void {
    const c = WebOrigins.canon(url);
    if (!c) return;
    const cur = this.seen.get(c);
    if (!cur || TIER_RANK[tier] > TIER_RANK[cur]) this.seen.set(c, tier);
  }
  addMany(urls: string[], tier: UrlTier): void {
    for (const u of urls) this.add(u, tier);
  }

  /** Is this URL one that appeared in context, and at what tier? (canonical comparison, not raw-string). */
  originOf(url: string): { seen: boolean; tier: UrlTier | null } {
    const c = WebOrigins.canon(url);
    const t = c ? this.seen.get(c) : undefined;
    return { seen: Boolean(t), tier: t ?? null };
  }

  /** Reset the per-turn budget (call once at the start of each user turn). */
  startTurn(): void {
    this.fetchesThisTurn = 0;
    this.newDomainsThisTurn = 0;
  }

  /** Budget check BEFORE a fetch — the two counters. */
  budgetCheck(host: string): { ok: boolean; reason?: string } {
    if (this.fetchesThisTurn >= this.maxFetches)
      return { ok: false, reason: `web_fetch budget exhausted this turn (${this.maxFetches} fetches)` };
    if (!this.knownDomains.has(host) && this.newDomainsThisTurn >= this.maxNewDomains)
      return { ok: false, reason: `new-domain budget exhausted this turn (${this.maxNewDomains} first-contact domains)` };
    return { ok: true };
  }

  /** Record a fetch AFTER it's allowed (updates both counters + the session domain set). */
  recordFetch(host: string): void {
    this.fetchesThisTurn++;
    if (!this.knownDomains.has(host)) {
      this.newDomainsThisTurn++;
      this.knownDomains.add(host);
    }
  }
}

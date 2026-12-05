/**
 * The SiteProbe port (spec #86): a deterministic single-load probe of an added site. Ticket #89 fills
 * this in (title/icon, focus hints, search, settled home origin, gated/redirecting URLs). Ticket #87
 * creates the port and a fake so Added Web Apps can be tested; nothing here probes yet.
 */
export interface SiteProbeResult {
  /** The page's title, when known. */
  title?: string;
  /** An icon URL, when known. */
  icon?: string;
  /** The settled home origin/address after loading, when it differs from what was typed. */
  homeUrl?: string;
  /** The site presented an interactive anti-bot or sign-in wall (still saveable). */
  gated?: boolean;
  /** The probe couldn't load the site at all. */
  failed?: boolean;
}

export interface SiteProbe {
  /** Single-load deterministic probe of `url`; never rejects. */
  probe(url: string): Promise<SiteProbeResult>;
}

/** A no-op probe (Ticket #87): nothing is fetched; nothing is learned. */
export const NULL_SITE_PROBE: SiteProbe = {
  async probe() {
    return {};
  },
};

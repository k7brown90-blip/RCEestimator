/**
 * WHICH PLATFORM sent a lead — ONE definition, read by the server, the CRM client and the tests
 * (Kyle, 2026-09-20, the four-phase funnel).
 *
 * This is NOT `Lead.source`. `source` records HOW a lead arrived (email | phone | web | manual |
 * referral | savannah_text | retention) and has history on every lead; it is untouched. Platform
 * records WHO SENT IT — the thing the marketing spend goes to — so phase 1 of the funnel
 * (lead -> opportunity, BY PLATFORM) can answer "is Google / Yelp / Nextdoor / Angi worth it".
 *
 * Tagged at intake: the website form sends it where it knows it; Kyle or Savannah picks it on a
 * phone lead. Carried onto the Customer at convert, so phase 4 (lifetime spend, repeat work)
 * can be read by the same dimension. Null = never recorded (every lead before this existed);
 * reports show that as "unknown" rather than guessing.
 */

// "x" added 2026-12-13 (the X profile work order): leads from X posts are tagged by their utm_source.
export const LEAD_PLATFORMS = ["google", "yelp", "nextdoor", "angi", "x", "referral", "repeat_customer", "other"] as const;
export type LeadPlatform = (typeof LEAD_PLATFORMS)[number];

/** How each value reads on a screen. */
export const LEAD_PLATFORM_LABELS: Record<LeadPlatform, string> = {
  google: "Google",
  yelp: "Yelp",
  nextdoor: "Nextdoor",
  angi: "Angi",
  x: "X",
  referral: "Referral",
  repeat_customer: "Repeat customer",
  other: "Other",
};

/** The report bucket for a lead or account that was never tagged. */
export const UNKNOWN_PLATFORM = "unknown";

export function isLeadPlatform(value: unknown): value is LeadPlatform {
  return typeof value === "string" && (LEAD_PLATFORMS as readonly string[]).includes(value);
}

/**
 * Loose intake normalisation for the webhook door only: the website is outside this repo and a
 * misspelt value must not cost a lead. "Google Ads" -> google, "Angi Leads" -> angi, anything
 * unrecognised -> null (unknown), never a 400.
 */
export function normalizeLeadPlatform(value: unknown): LeadPlatform | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (isLeadPlatform(v)) return v;
  if (v === "twitter") return "x";
  for (const p of LEAD_PLATFORMS) {
    // One letter is too short to prefix-match: "x" must not claim "xfinity".
    if (p !== "x" && v.startsWith(p)) return p;
  }
  if (v === "repeat" || v === "existing_customer") return "repeat_customer";
  return null;
}

/** utm_source values that mean the visitor came from X. */
const X_UTM_SOURCES = new Set(["x", "twitter", "x.com", "twitter.com", "t.co"]);

/**
 * The platform a website lead's ad tracking implies, for a lead that arrived with no platform of its
 * own. ONE rule for both website doors (POST /leads and the booking chat):
 * - a Google click id, or utm_source=google -> "google" (unchanged from 2026-12-07; a gclid wins
 *   over any utm_source);
 * - utm_source x / twitter (2026-12-13) -> "x";
 * - anything else -> null (the tracking line still shows the UTM values).
 */
export function platformFromAttribution(utmSource: string | null | undefined, gclid: string | null | undefined): LeadPlatform | null {
  if (gclid) return "google";
  const source = typeof utmSource === "string" ? utmSource.trim().toLowerCase() : "";
  if (source === "google") return "google";
  if (X_UTM_SOURCES.has(source)) return "x";
  return null;
}

export function platformLabel(value: string | null | undefined): string {
  if (!value) return "Unknown";
  return isLeadPlatform(value) ? LEAD_PLATFORM_LABELS[value] : value;
}

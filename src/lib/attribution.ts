/**
 * Google Ads attribution values that arrive from the website (Lead intake POST /leads and the
 * booking chat start). Shared so both doors clean them identically.
 */

/** One attribution value off a request body: a string, trimmed, sliced to `max`, blank -> null. Never throws, never refuses. */
export function cleanAttribution(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  return value.trim().slice(0, max) || null;
}

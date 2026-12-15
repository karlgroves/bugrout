/**
 * What the voice guidance says when a trip is rerouted (#380).
 *
 * A reroute during navigation can land on a route that leaves threat areas
 * unavoided, and the driver used to be told only "Route updated". The warning
 * is folded into that same utterance rather than spoken as a prompt of its
 * own, so it never competes with turn-by-turn guidance.
 */

import type { Route, UnavoidedThreats } from "@bugrout/shared";

export /** The reroute prompt when the new route may pass through a threat area. */
const REROUTE_THREAT_PROMPT =
  "Route updated. It may pass through a threat area.";

/**
 * Whether a reroute should warn that its new route may pass through a threat
 * area.
 *
 * Only when the new route leaves some area unavoided and is no better than
 * the route it replaces. A reroute that avoids more areas than before says
 * nothing extra. `"all"` ranks above any count.
 *
 * @param previous - What the route being replaced left unavoided.
 * @param next - What the new route leaves unavoided.
 * @returns True when the reroute prompt should carry the warning.
 */
export function rerouteLeavesThreatsUnavoided(
  previous: UnavoidedThreats | undefined,
  next: UnavoidedThreats | undefined,
): boolean {
  const rank = unavoidedRank(next);
  return rank > 0 && rank >= unavoidedRank(previous);
}

/**
 * The words spoken when `next` replaces `previous` mid-trip.
 *
 * @param previous - The route being driven until now.
 * @param next - The route that replaces it.
 * @returns "Route updated", with the threat warning when it applies.
 */
export function rerouteSpeech(previous: Route, next: Route): string {
  return rerouteLeavesThreatsUnavoided(
    previous.unavoidedThreats,
    next.unavoidedThreats,
  )
    ? REROUTE_THREAT_PROMPT
    : "Route updated";
}

/** An unavoided set as a number: absent is 0, `"all"` beats any count. */
function unavoidedRank(unavoided: UnavoidedThreats | undefined): number {
  if (unavoided === undefined) return 0;
  return unavoided === "all" ? Number.POSITIVE_INFINITY : unavoided;
}

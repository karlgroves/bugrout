/**
 * Where the driver is in a route's list of maneuvers, from their position.
 *
 * Used by NavigationController when guidance (re)starts mid-trip (#294) and
 * when it resumes on a road the route covers twice (#346).
 */

import { projectOntoPolyline } from "@/utils/geo";

import type { LatLng, Route, RouteManeuver } from "@bugrout/shared";

export /**
 * A maneuver is "passed" once the driver comes within this many metres.
 */
const MANEUVER_PASSED_THRESHOLD = 30;

/**
 * The first maneuver the driver has not yet passed: the first one no more
 * than {@link MANEUVER_PASSED_THRESHOLD} behind their position along the
 * route line.
 *
 * Each maneuver is placed on the line no earlier than the one before it, so
 * the turn back onto the main road after a spur lands on the return pass, not
 * the outbound one. The driver is placed no earlier than the maneuver before
 * `fromIndex` (less the passed threshold), which they had already reached.
 *
 * @param position - The driver's position.
 * @param route - The route being driven.
 * @param maneuvers - Every maneuver of the route, in order.
 * @param fromIndex - The maneuver guidance had reached; 0 when unknown.
 * @returns An index into `maneuvers`; 0 for a route with no line.
 */
export function maneuverIndexAhead(
  position: LatLng,
  route: Route,
  maneuvers: RouteManeuver[],
  fromIndex: number,
): number {
  const line = route.coordinates;
  let previous = 0;
  const along = maneuvers.map((maneuver) => {
    previous =
      projectOntoPolyline(maneuver.position, line, previous)?.alongMeters ??
      previous;
    return previous;
  });

  const reached = fromIndex > 0 ? (along.at(fromIndex - 1) ?? 0) : 0;
  const floor = Math.max(0, reached - MANEUVER_PASSED_THRESHOLD);
  const here = projectOntoPolyline(position, line, floor);
  if (!here) return 0;

  const index = along.findIndex(
    (at) => at > here.alongMeters - MANEUVER_PASSED_THRESHOLD,
  );
  return index === -1 ? Math.max(0, maneuvers.length - 1) : index;
}

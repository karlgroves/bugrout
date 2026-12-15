/**
 * State of the trip NavigationController is running.
 */

import type { Route } from "@bugrout/shared";

/**
 * The running trip's state, owned by NavigationController. Kept here so the
 * controller stays within the line limit.
 */
export interface NavigationState {
  route: Route;
  currentManeuverIndex: number;
  lastSpokenManeuverIndex: number;
  lastAnnouncedDistance: number;
  isHighFreqGps: boolean;
  running: boolean;
  /**
   * The maneuver index has not yet been checked against where the driver
   * actually is. True after `start()` and `updateRoute()`; cleared by
   * the first on-route GPS fix, which moves the index to the next maneuver
   * ahead of the driver (#294).
   */
  needsResync: boolean;
  /**
   * The maneuver guidance had reached when this trip was last driven: the
   * route store's index when navigation resumes on the same route, 0
   * otherwise. The resync uses it to pick the pass the driver is on where the
   * route covers a road twice, and then never moves guidance behind it (#346).
   * A driver who went back along the route is still placed where they are.
   */
  resumeFromIndex: number;
  /**
   * Settles when this trip's GPS has started, and rejects if it could not.
   * A second caller joining the trip while it starts waits on it too, so a
   * failure reaches every caller, not only the first (#347).
   */
  started?: Promise<void>;
}

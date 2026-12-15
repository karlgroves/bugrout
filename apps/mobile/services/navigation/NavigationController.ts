/**
 * Navigation Controller
 *
 * Central orchestrator for active turn-by-turn navigation.
 * Coordinates all real-time services:
 *
 * 1. Location tracking → position updates
 * 2. Maneuver advancement → current instruction
 * 3. Deviation detection → reroute trigger
 * 4. Voice announcements → TTS at approach distances
 * 5. Crowd signal → anonymous telemetry when opted in
 * 6. Battery optimization → dynamic GPS frequency
 * 7. Keep-awake → the screen stays on from start until stop or arrival
 *
 * Lifecycle: start() → running → stop(), arrival or tracking_lost. Every exit
 * releases keep-awake and the GPS subscription (#300).
 *
 * The trip owns that lifecycle, not the screen showing it. A screen that closes
 * calls release(), which ends the trip only when no other caller is still
 * following it (#345).
 */
/* eslint-disable complexity, sonarjs/cognitive-complexity -- pre-existing; tracked in docs/tech-debt.md (handleVoiceAnnouncements: layered distance/interval announcement rules) */

import { track, Events } from "@/platform/analytics";
import * as Haptics from "@/platform/haptics";
import * as KeepAwake from "@/platform/keepAwake";
import * as Speech from "@/platform/speech";
import { captureError } from "@/services/CrashReporting";
import { sendSignal } from "@/services/crowd/CrowdSignal";
import {
  startTracking,
  startBatterySavingTracking,
  stopTracking,
  type LocationUpdate,
} from "@/services/location/LocationTracker";
import { hasDeviated } from "@/services/routing/RouteEngine";
import { useRouteStore } from "@/stores/useRouteStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { haversineDistance } from "@/utils/geo";

import { MANEUVER_PASSED_THRESHOLD, maneuverIndexAhead } from "./ManeuverAhead";
import { createTripFollowers } from "./TripFollowers";

import type { LatLng, Route, RouteManeuver } from "@bugrout/shared";

/** Distance thresholds for voice announcements */
const VOICE_APPROACH_HIGHWAY = 500; // meters

/** Distance to next maneuver below which we switch to high-frequency GPS */
const HIGH_FREQ_THRESHOLD = 1000; // meters

/** Keep-awake tag; the screen stays on only while navigating (spec §7.1). */
const KEEP_AWAKE_TAG = "bugrout-navigation";

/**
 *
 */
export type NavigationEvent =
  | { type: "position"; update: LocationUpdate }
  | { type: "maneuver_advance"; index: number; maneuver: RouteManeuver }
  | { type: "deviation"; position: LatLng }
  | { type: "arrival" }
  /** GPS stopped and could not be restarted; navigation has ended. */
  | { type: "tracking_lost" }
  | { type: "voice"; text: string };

/**
 *
 */
export type NavigationEventHandler = (event: NavigationEvent) => void;

/**
 *
 */
interface NavigationState {
  route: Route;
  currentManeuverIndex: number;
  lastSpokenManeuverIndex: number;
  lastAnnouncedDistance: number;
  isHighFreqGps: boolean;
  running: boolean;
  /**
   * The maneuver index has not yet been checked against where the driver
   * actually is. True after {@link start} and {@link updateRoute}; cleared by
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
}

let state: NavigationState | null = null;
/** Every caller following the running trip; the newest receives its events. */
const followers = createTripFollowers<NavigationEvent>();

/** Emit a navigation event to the follower receiving them: the newest one. */
const { emit } = followers;

/**
 * Start active navigation for a given route.
 * Begins GPS tracking and event processing.
 */
export async function start(
  route: Route,
  onEvent: NavigationEventHandler,
): Promise<void> {
  if (state?.running && state.route.id === route.id) {
    // Already driving this route: hand events to the new caller and keep the
    // trip where it is. Restarting would reset guidance to the departure
    // maneuver mid-drive (#294).
    followers.follow(onEvent);
    if (state.currentManeuverIndex > 0) emitCurrentManeuver();
    return;
  }
  if (state?.running) {
    await stop();
  }

  // Resume carries on from where guidance had got to. The controller was
  // stopped, but the store keeps the index until the route is replaced
  // (setRoute) or cleared.
  const stored = useRouteStore.getState();
  const resumeFromIndex =
    stored.activeRoute?.id === route.id ? stored.currentManeuverIndex : 0;

  const nav: NavigationState = {
    route,
    currentManeuverIndex: 0,
    lastSpokenManeuverIndex: -1,
    lastAnnouncedDistance: Infinity,
    isHighFreqGps: true,
    running: true,
    needsResync: true,
    resumeFromIndex,
  };
  state = nav;
  followers.follow(onEvent);

  // Directions must stay on screen for the whole trip.
  await KeepAwake.activate(KEEP_AWAKE_TAG);

  // Start GPS tracking. Without it there is nothing to navigate with, so do
  // not leave the screen held awake or the trip marked running (#300).
  // A stop() or a newer start() while GPS starts replaces `state`; this call
  // must then not end the newer trip or announce a departure for this one.
  try {
    await startTracking(onLocationUpdate);
  } catch (err) {
    if (state === nav) await teardown(false);
    throw err;
  }
  if (state !== nav) {
    await releaseIfStopped();
    return;
  }

  // Announce departure
  announceVoice(getManeuverInstruction(route, 0) ?? "Starting navigation");
  track(Events.ROUTE_STARTED, {
    distance_km: Math.round(route.distance / 1000),
    legs: route.legs.length,
  });
}

/**
 * Stop active navigation and clean up all services, for every caller following
 * the trip. This is "end the trip"; a screen that is only closing calls
 * {@link release}.
 */
export async function stop(): Promise<void> {
  if (!state) return;
  await teardown(true);
}

/**
 * Stop following the trip with `onEvent`, the handler given to {@link start}.
 *
 * The trip ends only when its last follower lets go. Two navigation screens
 * can share one trip (a link to the running trip opens a second one), and
 * closing either used to stop guidance for the one still open (#345). If
 * `onEvent` was receiving the events, the follower before it gets them again
 * and is told which maneuver guidance has reached.
 *
 * Does nothing for a handler that is not following the running trip: one whose
 * trip already ended, or was replaced by a trip on another route.
 */
export async function release(onEvent: NavigationEventHandler): Promise<void> {
  const released = followers.release(onEvent);
  if (released === "last") await stop();
  else if (released === "receiver") emitCurrentManeuver();
}

/** Tell the receiving handler which maneuver guidance has reached. */
function emitCurrentManeuver(): void {
  if (!state) return;
  const index = state.currentManeuverIndex;
  const maneuver = getAllManeuvers(state.route).at(index);
  if (maneuver) emit({ type: "maneuver_advance", index, maneuver });
}

/**
 * End the trip: forget its state, release keep-awake and stop GPS. Every step
 * runs even if an earlier one fails, so a rejected keep-awake release cannot
 * leave GPS running (#300). Failures are reported, not thrown.
 *
 * @param silence - Also stop speech. False on arrival, so the arrival
 *   announcement is not cut off.
 */
async function teardown(silence: boolean): Promise<void> {
  if (state) state.running = false;
  state = null;
  followers.clear();

  const steps: [string, () => Promise<void> | void][] = [
    ["keep-awake", () => KeepAwake.deactivate(KEEP_AWAKE_TAG)],
    ["gps", () => stopTracking()],
  ];
  if (silence) {
    steps.push([
      "speech",
      () => {
        Speech.stop();
      },
    ]);
  }
  for (const [stage, step] of steps) {
    try {
      await step();
    } catch (err) {
      reportFailure(err, `navigation-stop-${stage}`);
    }
  }
}

/** Send a navigation lifecycle failure to crash reporting. */
function reportFailure(err: unknown, stage: string): void {
  captureError(err instanceof Error ? err : new Error(String(err)), { stage });
}

/**
 * Check if navigation is currently active.
 */
export function isActive(): boolean {
  return state?.running === true;
}

/**
 * Update the route (after reroute) without stopping navigation.
 */
export function updateRoute(newRoute: Route): void {
  if (!state) return;

  state.route = newRoute;
  state.currentManeuverIndex = 0;
  state.lastSpokenManeuverIndex = -1;
  state.lastAnnouncedDistance = Infinity;
  state.needsResync = true;
  state.resumeFromIndex = 0;

  announceVoice("Route updated");
}

/**
 * Synchronous location callback adapter. The GPS tracker expects a void-returning
 * callback, so we void the async handler's promise here and surface any failure.
 */
function onLocationUpdate(update: LocationUpdate): void {
  handleLocationUpdate(update).catch((err: unknown) => {
    console.error("[BugRout] location update handler failed:", err);
  });
}

/**
 * Core handler — processes every GPS location update.
 */
async function handleLocationUpdate(update: LocationUpdate): Promise<void> {
  if (!state?.running) return;

  const { route } = state;
  const position = update.position;

  // 1. Emit position event
  emit({ type: "position", update });

  // 2. Update Zustand store. Not before the resync: until then the index is
  // a placeholder, and writing it would lose where a resumed trip had got to.
  if (!state.needsResync) {
    useRouteStore
      .getState()
      .setCurrentManeuverIndex(state.currentManeuverIndex);
  }

  // 3. Check deviation (>500m from route). The store flag tracks the
  // condition on every fix, so it clears once the driver is back on route
  // (#298); setDeviated is a no-op when the value has not changed.
  const deviated = hasDeviated(position, route.coordinates);
  useRouteStore.getState().setDeviated(deviated);
  if (deviated) {
    void Haptics.notification("warning");
    track(Events.DEVIATION_DETECTED);
    emit({ type: "deviation", position });
    return; // Don't process maneuvers while deviated
  }

  // 4. Advance maneuver if we've passed the current one
  const maneuvers = getAllManeuvers(route);
  const currentManeuverIndex = resyncManeuverIndex(position, maneuvers);
  const currentManeuver = maneuvers[currentManeuverIndex];
  if (currentManeuverIndex < maneuvers.length && currentManeuver) {
    const distToManeuver = haversineDistance(
      position,
      currentManeuver.position,
    );

    // Check if we've passed this maneuver
    if (distToManeuver < MANEUVER_PASSED_THRESHOLD) {
      const nextIndex = currentManeuverIndex + 1;
      const nextManeuver = maneuvers[nextIndex];

      if (nextIndex >= maneuvers.length || !nextManeuver) {
        // Arrived at destination. Arrival is terminal: stop running before
        // anything else, so the next GPS fix cannot announce it again (#300),
        // then let the screen lock and stop GPS while the alert waits.
        state.running = false;
        announceVoice("You have arrived at your destination");
        emit({ type: "arrival" });
        useRouteStore.getState().setStatus("completed");
        await teardown(false);
        return;
      }

      state.currentManeuverIndex = nextIndex;
      // Record it now, not on the next fix: the driver may leave the screen
      // first, and Resume picks up from the stored index (#346).
      useRouteStore.getState().setCurrentManeuverIndex(nextIndex);
      void Haptics.selection(); // Subtle tick on maneuver advance
      emit({
        type: "maneuver_advance",
        index: nextIndex,
        maneuver: nextManeuver,
      });
    }

    // 5. Voice announcements at approach distances
    handleVoiceAnnouncements(position, maneuvers);

    // 6. Dynamic GPS frequency based on distance to next maneuver
    await handleGpsFrequency(distToManeuver, update);
  }

  // 7. Crowd signal (anonymous, rate-limited, opt-in)
  void sendSignal(position, update.speed, update.heading);
}

/**
 * On the first on-route fix after a start or a route change, move the maneuver
 * index to the next maneuver ahead of the driver.
 *
 * The index otherwise only advances when the driver comes within
 * {@link MANEUVER_PASSED_THRESHOLD} of the current maneuver. If navigation
 * (re)starts mid-trip — Resume on the trip banner after backing out of the
 * navigation screen, which stopped the controller — the index begins at the
 * departure maneuver, kilometres behind, and would never advance again (#294).
 * On a fresh start at the origin this leaves the index at 0.
 *
 * On a resumed trip the maneuver it had reached
 * ({@link NavigationState.resumeFromIndex}) settles which pass of a road the
 * route covers twice the driver is on. Where the route drives out a spur and
 * back over the same road, the nearest point on the route is ambiguous, and
 * taking the outbound pass put guidance back at the turn-around the driver
 * had already made, where it never advanced again (#346).
 *
 * @returns The index to use for this fix.
 */
function resyncManeuverIndex(
  position: LatLng,
  maneuvers: RouteManeuver[],
): number {
  if (!state) return 0;
  if (!state.needsResync) return state.currentManeuverIndex;
  state.needsResync = false;

  const from = state.resumeFromIndex;
  const index = maneuverIndexAhead(position, state.route, maneuvers, from);
  if (index > state.currentManeuverIndex) {
    const maneuver = maneuvers.at(index);
    state.currentManeuverIndex = index;
    if (maneuver) emit({ type: "maneuver_advance", index, maneuver });
  }
  useRouteStore.getState().setCurrentManeuverIndex(state.currentManeuverIndex);
  return state.currentManeuverIndex;
}

/**
 * Handle voice announcements at approach distances.
 */
function handleVoiceAnnouncements(
  position: LatLng,
  maneuvers: RouteManeuver[],
): void {
  if (!state || !useSettingsStore.getState().voiceEnabled) return;

  const idx = state.currentManeuverIndex;
  if (idx >= maneuvers.length) return;

  const maneuver = maneuvers[idx];
  if (!maneuver) return;
  const dist = haversineDistance(position, maneuver.position);
  const threshold = VOICE_APPROACH_HIGHWAY; // Simplified: same threshold for all roads

  // Announce when approaching (within threshold) and haven't announced yet
  if (dist < threshold && state.lastSpokenManeuverIndex !== idx) {
    announceVoice(maneuver.instruction);
    state.lastSpokenManeuverIndex = idx;
  }

  // Announce distance countdown at 200m intervals for long approaches
  if (dist < 1000 && dist > MANEUVER_PASSED_THRESHOLD) {
    const rounded = Math.round(dist / 200) * 200;
    if (rounded < state.lastAnnouncedDistance && rounded > 0) {
      // Only announce significant distances
      if (rounded === 200 || rounded === 400) {
        const distText =
          rounded >= 1000
            ? `${(rounded / 1000).toFixed(1)} kilometers`
            : `${rounded} meters`;
        announceVoice(`In ${distText}, ${maneuver.instruction.toLowerCase()}`);
      }
      state.lastAnnouncedDistance = rounded;
    }
  }
}

/**
 * Dynamically adjust GPS frequency based on proximity to next maneuver.
 * Saves battery on long straight segments.
 */
async function handleGpsFrequency(
  distToNextManeuver: number,
  _currentUpdate: LocationUpdate,
): Promise<void> {
  if (!state || !useSettingsStore.getState().batteryOptimization) return;

  // High frequency near a maneuver, battery-saving on straight segments.
  const shouldBeHighFreq = distToNextManeuver < HIGH_FREQ_THRESHOLD;
  // Keep this trip's state: a stop() during the awaits below replaces `state`.
  const nav = state;
  if (shouldBeHighFreq === nav.isHighFreqGps) return;

  // Flip first so a fix that arrives mid-switch does not start a second one.
  const previous = nav.isHighFreqGps;
  nav.isHighFreqGps = shouldBeHighFreq;
  try {
    await stopTracking();
    await startGps(shouldBeHighFreq);
    // Stopped while switching: do not leave the new subscription running.
    if (state !== nav) await releaseIfStopped();
  } catch (err) {
    // The old subscription is already gone. Restore the mode that was working;
    // if GPS will not start at all, end the trip loudly rather than leave it
    // "running" with no positions and the screen held awake (#300).
    reportFailure(err, "gps-frequency");
    nav.isHighFreqGps = previous;
    if (state !== nav) return;
    try {
      await startGps(previous);
      if (state !== nav) await releaseIfStopped();
    } catch (restoreErr) {
      reportFailure(restoreErr, "gps-restore");
      // Only this trip lost GPS. A trip started since has its own handler.
      if (state !== nav) return;
      emit({ type: "tracking_lost" });
      await stop();
    }
  }
}

/**
 * GPS finished starting for a trip that has since ended. With no trip left,
 * stop the subscription it opened. If a newer trip is running, leave it:
 * `onLocationUpdate` feeds whichever trip is current, and stopping would cut
 * off that trip's GPS.
 */
async function releaseIfStopped(): Promise<void> {
  if (!state) await stopTracking();
}

/** Start GPS in high-frequency or battery-saving mode. */
function startGps(highFreq: boolean): Promise<void> {
  return highFreq
    ? startTracking(onLocationUpdate)
    : startBatterySavingTracking(onLocationUpdate);
}

/**
 * Speak text via device TTS.
 */
function announceVoice(text: string): void {
  if (!useSettingsStore.getState().voiceEnabled) return;

  // Stop any current speech before starting new
  Speech.stop();
  Speech.speak(text, {
    language: "en",
    rate: 0.9,
    pitch: 1.0,
  });

  emit({ type: "voice", text });
}

/**
 * Get a specific maneuver instruction text.
 */
function getManeuverInstruction(route: Route, index: number): string | null {
  const maneuvers = getAllManeuvers(route);
  return maneuvers[index]?.instruction ?? null;
}

/**
 * Flatten all maneuvers from all legs into a single array.
 */
export function getAllManeuvers(route: Route): RouteManeuver[] {
  return route.legs.flatMap((leg) => leg.maneuvers);
}

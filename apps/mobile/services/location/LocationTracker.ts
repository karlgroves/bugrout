/**
 * Location Tracker
 *
 * Manages GPS tracking for navigation.
 * Supports foreground and background location modes.
 * Provides heading/bearing for map rotation.
 */

import * as Location from "@/platform/location";
import {
  DEMO_ORIGIN,
  demoFix,
  startDemoDrive,
} from "@/services/location/DemoLocation";
import { useRouteStore } from "@/stores/useRouteStore";
import { useSettingsStore } from "@/stores/useSettingsStore";

import type { LatLng } from "@bugrout/shared";

/**
 *
 */
export interface LocationUpdate {
  position: LatLng;
  heading: number; // degrees
  speed: number; // m/s
  accuracy: number; // meters
  timestamp: number;
}

/**
 *
 */
export type LocationCallback = (update: LocationUpdate) => void;

/** What one caller's tracking holds open, so it can be stopped on its own. */
interface Tracking {
  position: Location.LocationSubscription | null;
  heading: Location.LocationSubscription | null;
  stopDemo: (() => void) | null;
}

/**
 * Tracking by caller, keyed on the callback each one passed to
 * {@link startTracking}. The map and the navigation controller both track at
 * once; one subscription shared between them let each overwrite or stop the
 * other's GPS (#347).
 */
const trackings = new Map<LocationCallback, Tracking>();
let currentHeading = 0;

/** Stop everything one caller's tracking holds open. */
function removeAll(own: Tracking): void {
  own.stopDemo?.();
  own.stopDemo = null;
  own.position?.remove();
  own.position = null;
  own.heading?.remove();
  own.heading = null;
}

/** Whether positions come from the demo location instead of GPS (#205). */
function demoLocationOn(): boolean {
  return useSettingsStore.getState().demoLocation;
}

/** The route the demo drives: only a trip under way, never a preview. */
function demoRoute(): readonly LatLng[] | null {
  const { status, activeRoute } = useRouteStore.getState();
  const driving =
    status === "active" || status === "rerouting" || status === "completed";
  return driving ? (activeRoute?.coordinates ?? null) : null;
}

/**
 * Request location permissions.
 * Returns true if foreground permission granted.
 */
async function requestPermissions(): Promise<{
  foreground: boolean;
  background: boolean;
}> {
  const { status: foregroundStatus } =
    await Location.requestForegroundPermissionsAsync();
  const foreground = foregroundStatus === "granted";

  let background = false;
  if (foreground) {
    const { status: bgStatus } =
      await Location.requestBackgroundPermissionsAsync();
    background = bgStatus === "granted";
  }

  return { foreground, background };
}

/**
 * Start continuous GPS tracking for `onUpdate`.
 * Uses ~1Hz updates for active navigation.
 *
 * A caller has at most one tracking: starting again with the same callback
 * replaces it, and a {@link stopTracking} for that callback while this call is
 * still starting cancels it. A start that was replaced or stopped before it
 * finished removes what it opened and resolves without error (#347).
 */
export async function startTracking(
  onUpdate: LocationCallback,
  options?: {
    /** GPS update interval in ms. Default: 1000 (1Hz) */
    intervalMs?: number;
    /** Minimum distance change in meters to trigger update. Default: 5 */
    distanceFilter?: number;
  },
): Promise<void> {
  const previous = trackings.get(onUpdate);
  if (previous) removeAll(previous);
  const own: Tracking = { position: null, heading: null, stopDemo: null };
  trackings.set(onUpdate, own);
  const current = (): boolean => trackings.get(onUpdate) === own;

  if (demoLocationOn()) {
    own.stopDemo = startDemoDrive(onUpdate, demoRoute);
    return;
  }

  try {
    await watchAll(own, onUpdate, options);
  } catch (error) {
    removeAll(own);
    if (!current()) return;
    trackings.delete(onUpdate);
    throw error;
  }
  // Replaced or stopped while starting: keep nothing open.
  if (!current()) removeAll(own);
}

/** Open the compass and position watches for one caller's tracking. */
async function watchAll(
  own: Tracking,
  onUpdate: LocationCallback,
  options: { intervalMs?: number; distanceFilter?: number } | undefined,
): Promise<void> {
  const perms = await requestPermissions();
  if (!perms.foreground) {
    throw new Error("Location permission not granted");
  }

  // Start heading tracking. Heading only rotates the map, so a device whose
  // compass cannot start (no magnetometer, sensor error) still navigates on
  // its real position; it must not block position tracking.
  try {
    own.heading = await Location.watchHeadingAsync((heading) => {
      // trueHeading is -1 when true north is unavailable; fall back to magnetic.
      currentHeading =
        heading.trueHeading >= 0 ? heading.trueHeading : heading.magHeading;
    });
  } catch (error) {
    console.warn("[BugRout] Compass heading unavailable:", error);
  }

  // Start position tracking. If the watch cannot start (location services
  // off, provider unavailable), the caller stops the compass before
  // rethrowing: a trip with no position must not leave the sensor running.
  own.position = await watchPosition(onUpdate, options);
}

/** Subscribes to GPS fixes and forwards each one as a LocationUpdate. */
function watchPosition(
  onUpdate: LocationCallback,
  options: { intervalMs?: number; distanceFilter?: number } | undefined,
): Promise<Location.LocationSubscription> {
  return Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.BestForNavigation,
      timeInterval: options?.intervalMs ?? 1000,
      distanceInterval: options?.distanceFilter ?? 5,
    },
    (location) => {
      onUpdate({
        position: {
          lat: location.coords.latitude,
          lng: location.coords.longitude,
        },
        heading: currentHeading,
        speed: Math.max(0, location.coords.speed ?? 0),
        accuracy: location.coords.accuracy ?? 999,
        timestamp: location.timestamp,
      });
    },
  );
}

/**
 * Switch to battery-saving mode: lower frequency, larger distance filter.
 * Call when user is on a long straight segment with no upcoming turn.
 */
export async function startBatterySavingTracking(
  onUpdate: LocationCallback,
): Promise<void> {
  await startTracking(onUpdate, {
    intervalMs: 3000,
    distanceFilter: 20,
  });
}

/**
 * Stop the GPS tracking `onUpdate` started. Other callers' tracking keeps
 * running: the map closing must not stop a trip's GPS (#347).
 */
export function stopTracking(onUpdate: LocationCallback): Promise<void> {
  const own = trackings.get(onUpdate);
  trackings.delete(onUpdate);
  if (own) removeAll(own);
  return Promise.resolve();
}

/**
 * Get current position (one-shot).
 */
export async function getCurrentPosition(): Promise<LocationUpdate> {
  if (demoLocationOn()) return demoFix(DEMO_ORIGIN);

  const perms = await requestPermissions();
  if (!perms.foreground) {
    throw new Error("Location permission not granted");
  }

  const location = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.High,
  });

  return {
    position: {
      lat: location.coords.latitude,
      lng: location.coords.longitude,
    },
    heading: currentHeading,
    speed: Math.max(0, location.coords.speed ?? 0),
    accuracy: location.coords.accuracy ?? 999,
    timestamp: location.timestamp,
  };
}

/**
 * Each caller's GPS tracking is its own (#347).
 *
 * The map and the navigation controller track at once. The tracker kept one
 * subscription for both, so a second start overwrote the first and left it
 * running with nothing able to stop it, and either caller's stop ended the
 * other's GPS.
 */
import {
  startTracking,
  stopTracking,
} from "@/services/location/LocationTracker";
import { useSettingsStore } from "@/stores/useSettingsStore";

import type { LocationCallback } from "@/services/location/LocationTracker";

interface Watch {
  remove: jest.Mock;
}

const mockWatchPosition = jest.fn<Promise<Watch>, []>();

jest.mock("@/platform/location", () => ({
  Accuracy: { High: 4, BestForNavigation: 6 },
  requestForegroundPermissionsAsync: () =>
    Promise.resolve({ status: "granted" }),
  requestBackgroundPermissionsAsync: () =>
    Promise.resolve({ status: "denied" }),
  getCurrentPositionAsync: jest.fn(),
  watchPositionAsync: () => mockWatchPosition(),
  watchHeadingAsync: () => Promise.resolve({ remove: jest.fn() }),
}));

/** A position watch whose start the test resolves by hand. */
function pendingWatch(): { watch: Watch; open: () => void } {
  const watch: Watch = { remove: jest.fn() };
  let open = (): void => undefined;
  mockWatchPosition.mockImplementationOnce(
    () =>
      new Promise<Watch>((resolve) => {
        open = () => {
          resolve(watch);
        };
      }),
  );
  return {
    watch,
    open: () => {
      open();
    },
  };
}

/** A position watch that starts at once. */
function readyWatch(): Watch {
  const watch: Watch = { remove: jest.fn() };
  mockWatchPosition.mockResolvedValueOnce(watch);
  return watch;
}

/** Let the tracker's awaits run up to the position watch. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

const started: LocationCallback[] = [];

/** Start tracking for `cb`, remembering it for cleanup. */
function track(cb: LocationCallback): Promise<void> {
  started.push(cb);
  return startTracking(cb);
}

beforeEach(() => {
  mockWatchPosition.mockReset();
  useSettingsStore.setState({ demoLocation: false });
});

afterEach(async () => {
  for (const cb of started.splice(0)) await stopTracking(cb);
});

describe("LocationTracker ownership (#347)", () => {
  it("stopping one caller leaves another caller's GPS running", async () => {
    const mapWatch = readyWatch();
    const tripWatch = readyWatch();
    const map = jest.fn();
    const trip = jest.fn();

    await track(map);
    await track(trip);
    await stopTracking(map);

    expect(mapWatch.remove).toHaveBeenCalledTimes(1);
    expect(tripWatch.remove).not.toHaveBeenCalled();

    await stopTracking(trip);
    expect(tripWatch.remove).toHaveBeenCalledTimes(1);
  });

  it("a stop while the watch is starting removes it when it opens", async () => {
    const { watch, open } = pendingWatch();
    const cb = jest.fn();

    const starting = track(cb);
    await settle();
    await stopTracking(cb);
    open();

    await expect(starting).resolves.toBeUndefined();
    expect(watch.remove).toHaveBeenCalledTimes(1);
  });

  it("a newer start for the same caller replaces one still starting", async () => {
    const first = pendingWatch();
    const second = readyWatch();
    const cb = jest.fn();

    const starting = track(cb);
    await settle();
    await track(cb);
    first.open();
    await starting;

    // The older watch opened last, but is not the one kept.
    expect(first.watch.remove).toHaveBeenCalledTimes(1);
    expect(second.remove).not.toHaveBeenCalled();

    await stopTracking(cb);
    expect(second.remove).toHaveBeenCalledTimes(1);
  });

  it("starting again with the same caller removes its running watch", async () => {
    const first = readyWatch();
    readyWatch();
    const cb = jest.fn();

    await track(cb);
    await track(cb);

    expect(first.remove).toHaveBeenCalledTimes(1);
  });
});

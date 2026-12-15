/**
 * start() while an earlier start() is still waiting on keep-awake or GPS
 * (#347).
 *
 * A trip that is still starting can be stopped, replaced by a trip on another
 * route, or joined by a second caller for the same route. Each of those must
 * leave exactly the newest trip's GPS running, and a failure must reach every
 * caller following the trip.
 */

import * as Speech from "@/platform/speech";
import { captureError } from "@/services/CrashReporting";
import * as NavController from "@/services/navigation/NavigationController";

import type { LocationCallback } from "@/services/location/LocationTracker";
import type { NavigationEvent } from "@/services/navigation/NavigationController";
import type { LatLng, Route } from "@bugrout/shared";

/** A promise the test settles by hand. */
interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  let reject = (_err: Error): void => undefined;
  const promise = new Promise<void>((_resolve, _reject) => {
    resolve = _resolve;
    reject = _reject;
  });
  return { promise, resolve, reject };
}

const mockActivate = jest.fn<Promise<void>, []>();
const mockDeactivate = jest.fn<Promise<void>, []>();
const mockStartTracking = jest.fn<Promise<void>, [LocationCallback]>();
const mockStopTracking = jest.fn<Promise<void>, []>();

jest.mock("@/platform/keepAwake", () => ({
  activate: () => mockActivate(),
  deactivate: () => mockDeactivate(),
}));
jest.mock("@/services/location/LocationTracker", () => ({
  startTracking: (cb: LocationCallback) => mockStartTracking(cb),
  startBatterySavingTracking: () => Promise.resolve(),
  stopTracking: () => mockStopTracking(),
}));
jest.mock("@/services/CrashReporting", () => ({ captureError: jest.fn() }));
jest.mock("@/platform/speech", () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock("@/platform/haptics", () => ({
  selection: jest.fn(),
  notification: jest.fn(),
}));
jest.mock("@/platform/analytics", () => ({
  track: jest.fn(),
  Events: { ROUTE_STARTED: "route_started" },
}));
jest.mock("@/services/crowd/CrowdSignal", () => ({ sendSignal: jest.fn() }));
jest.mock("@/services/routing/RouteEngine", () => ({
  hasDeviated: () => false,
}));

const START: LatLng = { lat: 39.29, lng: -76.61 };
const END: LatLng = { lat: 39.3, lng: -76.6 };

function makeRoute(id: string, departure: string): Route {
  return {
    id,
    summary: "via Main St",
    geometry: "",
    coordinates: [START, END],
    distance: 1400,
    duration: 120,
    legs: [
      {
        distance: 1400,
        duration: 120,
        maneuvers: [
          {
            type: "depart",
            instruction: departure,
            streetName: "Main St",
            distance: 0,
            duration: 0,
            position: START,
            bearingAfter: 0,
          },
          {
            type: "arrive",
            instruction: "You have arrived",
            streetName: "Main St",
            distance: 1400,
            duration: 120,
            position: END,
            bearingAfter: 0,
          },
        ],
      },
    ],
  };
}

const routeA = makeRoute("trip-a", "Head north on Main St");
const routeB = makeRoute("trip-b", "Head south on Oak Ave");

/** Let pending promise continuations run. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** The texts spoken, in order. */
function spoken(): string[] {
  return jest.mocked(Speech.speak).mock.calls.map(([text]) => text);
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockActivate.mockResolvedValue(undefined);
  mockDeactivate.mockResolvedValue(undefined);
  mockStartTracking.mockResolvedValue(undefined);
  mockStopTracking.mockResolvedValue(undefined);
  await NavController.stop();
  jest.clearAllMocks();
});

afterEach(async () => {
  await NavController.stop();
});

describe("NavigationController start() races (#347)", () => {
  it("tells a second caller for the same route when GPS then fails", async () => {
    const gps = deferred();
    mockStartTracking.mockReturnValueOnce(gps.promise);
    const first = jest.fn<undefined, [NavigationEvent]>();
    const second = jest.fn<undefined, [NavigationEvent]>();

    const firstStart = NavController.start(routeA, first);
    await flush();
    const secondStart = NavController.start(routeA, second);
    gps.reject(new Error("Location permission not granted"));

    await expect(firstStart).rejects.toThrow("Location permission");
    await expect(secondStart).rejects.toThrow("Location permission");
    expect(NavController.isActive()).toBe(false);
  });

  it("a second caller for the same route waits until GPS has started", async () => {
    const gps = deferred();
    mockStartTracking.mockReturnValueOnce(gps.promise);
    let secondDone = false;

    void NavController.start(routeA, jest.fn());
    await flush();
    const secondStart = NavController.start(routeA, jest.fn()).then(() => {
      secondDone = true;
    });
    await flush();
    expect(secondDone).toBe(false);

    gps.resolve();
    await secondStart;
    expect(secondDone).toBe(true);
    expect(mockStartTracking).toHaveBeenCalledTimes(1);
  });

  it("a stop while keep-awake is starting never starts GPS", async () => {
    const awake = deferred();
    mockActivate.mockReturnValueOnce(awake.promise);

    const starting = NavController.start(routeA, jest.fn());
    await flush();
    await NavController.stop();
    mockDeactivate.mockClear();
    awake.resolve();
    await starting;

    expect(mockStartTracking).not.toHaveBeenCalled();
    // Released again once the late activation lands, so the screen can lock.
    expect(mockDeactivate).toHaveBeenCalledTimes(1);
    expect(spoken()).toEqual([]);
    expect(NavController.isActive()).toBe(false);
  });

  it("a trip replaced while keep-awake is starting leaves only the newer trip's GPS", async () => {
    const awakeA = deferred();
    mockActivate.mockReturnValueOnce(awakeA.promise);

    const startA = NavController.start(routeA, jest.fn());
    await flush();
    const startB = NavController.start(routeB, jest.fn());
    awakeA.resolve();
    await Promise.all([startA, startB]);

    // Only trip B starts GPS: trip A starting it late would replace B's.
    expect(mockStartTracking).toHaveBeenCalledTimes(1);
    expect(spoken()).toEqual(["Head south on Oak Ave"]);
    // Trip A ending did not take the screen's keep-awake from trip B.
    mockDeactivate.mockClear();
    await flush();
    expect(mockDeactivate).not.toHaveBeenCalled();
    expect(NavController.isActive()).toBe(true);
  });

  it("a trip replaced while GPS is starting does not stop the newer trip", async () => {
    const gpsA = deferred();
    mockStartTracking.mockReturnValueOnce(gpsA.promise);

    const startA = NavController.start(routeA, jest.fn());
    await flush();
    const startB = NavController.start(routeB, jest.fn());
    await flush();
    mockStopTracking.mockClear();
    gpsA.reject(new Error("Location provider is unavailable"));

    await expect(startA).rejects.toThrow("Location provider");
    await startB;
    expect(mockStopTracking).not.toHaveBeenCalled();
    expect(spoken()).toEqual(["Head south on Oak Ave"]);
    expect(NavController.isActive()).toBe(true);
  });

  it("a trip that ends late does not release a trip started meanwhile", async () => {
    // Trip A's keep-awake lands while trip B is replacing it, so A finds no
    // trip and releases. Trip B then starts before A's release finishes.
    const awakeA = deferred();
    const teardownA = deferred();
    const releaseA = deferred();
    mockActivate.mockReturnValueOnce(awakeA.promise);
    mockDeactivate
      .mockReturnValueOnce(teardownA.promise)
      .mockReturnValueOnce(releaseA.promise);
    const calls: string[] = [];
    mockStartTracking.mockImplementation(() => {
      calls.push("start");
      return Promise.resolve();
    });
    mockStopTracking.mockImplementation(() => {
      calls.push("stop");
      return Promise.resolve();
    });

    const startA = NavController.start(routeA, jest.fn());
    await flush();
    const startB = NavController.start(routeB, jest.fn());
    await flush();
    awakeA.resolve();
    await flush();
    teardownA.resolve();
    await startB;
    releaseA.resolve();
    await startA;
    await flush();

    // Nothing stops GPS after trip B starts it.
    expect(calls.slice(calls.lastIndexOf("start") + 1)).toEqual([]);
    expect(NavController.isActive()).toBe(true);
  });

  it("a failed release for a stopped trip is reported, not thrown", async () => {
    const awake = deferred();
    mockActivate.mockReturnValueOnce(awake.promise);

    const starting = NavController.start(routeA, jest.fn());
    await flush();
    await NavController.stop();
    mockDeactivate.mockRejectedValueOnce(
      new Error("keep-awake release failed"),
    );
    awake.resolve();

    await expect(starting).resolves.toBeUndefined();
    expect(captureError).toHaveBeenCalledWith(expect.any(Error), {
      stage: "navigation-release-keep-awake",
    });
  });
});

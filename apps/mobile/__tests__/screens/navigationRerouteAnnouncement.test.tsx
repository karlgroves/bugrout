/**
 * A reroute says "Route updated" once (#344).
 *
 * The navigation screen used to hand a recalculated route to the controller
 * twice: once from the handler that calculated it, and again from the effect
 * that watches the trip's route id. Each hand-over speaks, so the driver heard
 * the prompt start, get cut off, and start again.
 *
 * The screen runs against the real NavigationController here, with speech and
 * GPS mocked, so the test counts what would reach the speaker.
 */

import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import NavigationScreen from "@/app/navigation/[routeId]";
import { useRouteStore } from "@/stores/useRouteStore";
import { useSettingsStore } from "@/stores/useSettingsStore";

import type { LocationCallback } from "@/services/location/LocationTracker";
import type { LatLng, Route, UnavoidedThreats } from "@bugrout/shared";

const ROUTE_ID = "reroute-announcement";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ routeId: "reroute-announcement" }),
}));

const mockSpeak = jest.fn<undefined, [string, object | undefined]>();
jest.mock("@/platform/speech", () => ({
  speak: (text: string, options?: object) => {
    mockSpeak(text, options);
  },
  stop: jest.fn(),
}));

let mockOnLocation: LocationCallback | null = null;
jest.mock("@/services/location/LocationTracker", () => ({
  startTracking: (cb: LocationCallback) => {
    mockOnLocation = cb;
    return Promise.resolve();
  },
  startBatterySavingTracking: () => Promise.resolve(),
  stopTracking: () => Promise.resolve(),
}));

let mockOffRoute = false;
const mockCalculate = jest.fn<Promise<Route>, unknown[]>();
jest.mock("@/services/routing/RouteEngine", () => ({
  hasDeviated: () => mockOffRoute,
  estimateRemaining: () => ({ distance: 10000, duration: 540 }),
  calculateSmartRoute: (...args: unknown[]) => mockCalculate(...args),
}));

jest.mock("@/platform/keepAwake", () => ({
  activate: () => Promise.resolve(),
  deactivate: () => Promise.resolve(),
}));
jest.mock("@/platform/haptics", () => ({
  selection: jest.fn(),
  notification: jest.fn(),
}));
jest.mock("@/platform/analytics", () => ({ track: jest.fn(), Events: {} }));
jest.mock("@/services/CrashReporting", () => ({ captureError: jest.fn() }));
jest.mock("@/services/crowd/CrowdSignal", () => ({ sendSignal: jest.fn() }));

jest.mock("@/components/navigation/RouteBody", () => ({
  RouteBody: () => null,
}));
jest.mock("@/hooks/useBattery", () => ({
  useBattery: () => ({ level: null, isCharging: false }),
}));
jest.mock("@/hooks/useFuelRange", () => ({
  useFuelRange: () => ({
    stop: {
      resource: {
        id: "osm-1",
        type: "fuel",
        name: "Wawa, Route 40",
        lat: 39.05,
        lng: -76.6,
        address: null,
        metadata: {},
        source: "osm",
        fetchedAt: 0,
        regionId: "md",
      },
      distanceAhead: 5000,
    },
    rangeRemaining: 6000,
    warn: true,
  }),
}));
jest.mock("@/db/queries/preferences", () => ({
  getEmergencyContacts: () => Promise.resolve([]),
}));

const START: LatLng = { lat: 39.0, lng: -76.6 };
const END: LatLng = { lat: 39.1, lng: -76.6 };

/** A two-maneuver route from START to END under the given id. */
function routeWithId(id: string): Route {
  return {
    id,
    summary: "via Route 1",
    geometry: "",
    coordinates: [START, END],
    distance: 11000,
    duration: 600,
    legs: [
      {
        distance: 11000,
        duration: 600,
        maneuvers: [
          {
            type: "depart",
            instruction: "Head north on Route 1",
            streetName: "Route 1",
            distance: 11000,
            duration: 600,
            position: START,
            bearingAfter: 0,
          },
          {
            type: "arrive",
            instruction: "You have arrived",
            streetName: "",
            distance: 0,
            duration: 0,
            position: END,
            bearingAfter: 0,
          },
        ],
      },
    ],
  };
}

/** A route under the given id that left some threat areas unavoided. */
function routeLeaving(id: string, unavoided: UnavoidedThreats): Route {
  return { ...routeWithId(id), unavoidedThreats: unavoided };
}

/** Feed one GPS fix just past the start and let the async handler finish. */
async function fix(): Promise<void> {
  await act(async () => {
    mockOnLocation?.({
      position: { lat: 39.01, lng: -76.6 },
      heading: 0,
      speed: 10,
      accuracy: 5,
      timestamp: Date.now(),
    });
    await new Promise((resolve) => setImmediate(resolve));
  });
}

/** Everything sent to the speaker, in order. */
function spoken(): string[] {
  return mockSpeak.mock.calls.map(([text]) => text);
}

/** How many times "Route updated" was sent to the speaker. */
function routeUpdatedCount(): number {
  return mockSpeak.mock.calls.filter(([text]) => text === "Route updated")
    .length;
}

beforeEach(() => {
  mockSpeak.mockClear();
  mockCalculate.mockReset();
  mockOnLocation = null;
  mockOffRoute = false;
  useSettingsStore.setState({ voiceEnabled: true });
  useRouteStore.getState().clearRoute();
  useRouteStore.getState().setRoute(routeWithId(ROUTE_ID));
  useRouteStore.getState().startNavigation();
});

describe("navigation screen reroute announcement (#344)", () => {
  it('says "Route updated" once when the driver recalculates', async () => {
    mockOffRoute = true; // the next fix is off route, so Recalculate is offered
    mockCalculate.mockResolvedValue(routeWithId("recalculated"));
    const view = await render(<NavigationScreen />);
    await fix();

    await fireEvent.press(screen.getByTestId("reroute-btn"));
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(useRouteStore.getState().activeRoute?.id).toBe("recalculated");
    expect(routeUpdatedCount()).toBe(1);
    // A plain reroute prompt is not held: the next turn may replace it.
    const call = mockSpeak.mock.calls.find(([t]) => t === "Route updated");
    expect(call?.[1]).not.toHaveProperty("onDone");
    await view.unmount();
  });

  it('says "Route updated" once when a fuel stop is added', async () => {
    mockCalculate.mockResolvedValue(routeWithId("via-fuel"));
    const view = await render(<NavigationScreen />);
    await fix();

    await fireEvent.press(screen.getByTestId("fuel-range-add-stop-btn"));
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(useRouteStore.getState().activeRoute?.id).toBe("via-fuel");
    expect(routeUpdatedCount()).toBe(1);
    await view.unmount();
  });
});

/** What a reroute onto a route with unavoided threat areas says (#380). */
const THREAT_PROMPT = "Route updated. It may pass through a threat area.";

/** Reroute through the fuel stop and let the new route settle. */
async function addFuelStop(): Promise<void> {
  await fireEvent.press(screen.getByTestId("fuel-range-add-stop-btn"));
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
}

describe("navigation screen unavoided threat areas (#380)", () => {
  it("says so in the reroute prompt and shows it for the rest of the trip", async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions")
      .mockImplementation(jest.fn());
    announce.mockClear();
    mockCalculate.mockResolvedValue(routeLeaving("via-fuel", 2));
    const view = await render(<NavigationScreen />);
    await fix();
    expect(screen.queryByTestId("unavoided-threats")).toBeNull();

    await addFuelStop();

    // One utterance in the controller's voice guidance, not a second prompt,
    // and held, so the next turn prompt queues behind it instead of cutting
    // it off.
    const threatCalls = mockSpeak.mock.calls.filter(
      ([t]) => t === THREAT_PROMPT,
    );
    expect(threatCalls).toHaveLength(1);
    expect(threatCalls[0]?.[1]).toHaveProperty("onDone", expect.any(Function));
    expect(routeUpdatedCount()).toBe(0);
    const notice = screen.getByTestId("unavoided-threats");
    expect(notice).toHaveTextContent(
      /^2 threat areas on this trip could not be avoided/,
    );
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
    // With voice guidance on, the notice does not announce over it.
    expect(announce).not.toHaveBeenCalledWith(
      expect.stringContaining("could not be avoided"),
      expect.anything(),
    );
    announce.mockRestore();
    await view.unmount();
  });

  it("announces the notice to the screen reader when voice guidance is off", async () => {
    // Nothing is spoken with voice guidance off, and iOS VoiceOver does not
    // read a live region, so the notice announces itself, queued (#380).
    useSettingsStore.setState({ voiceEnabled: false });
    const announce = jest
      .spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions")
      .mockImplementation(jest.fn());
    announce.mockClear();
    mockCalculate.mockResolvedValue(routeLeaving("via-fuel", 2));
    const view = await render(<NavigationScreen />);
    await fix();

    await addFuelStop();

    expect(mockSpeak).not.toHaveBeenCalled();
    const notice = screen.getByTestId("unavoided-threats");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
    const threatAnnouncements = announce.mock.calls.filter(([message]) =>
      message.includes("could not be avoided"),
    );
    expect(threatAnnouncements).toEqual([
      [
        expect.stringMatching(
          /^2 threat areas on this trip could not be avoided.*Watch for threat areas ahead/,
        ),
        { queue: true },
      ],
    ]);
    announce.mockRestore();
    await view.unmount();
  });

  it("announces it again, with voice guidance off, when a reroute is no better", async () => {
    // The voice guidance warns on every reroute that is no better; the
    // announcement keeps the same pace when it stands in for it, even though
    // the notice's words do not change.
    useSettingsStore.setState({ voiceEnabled: false });
    useRouteStore.getState().setRoute(routeLeaving(ROUTE_ID, 1));
    useRouteStore.getState().startNavigation();
    const announce = jest
      .spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions")
      .mockImplementation(jest.fn());
    announce.mockClear();
    mockCalculate.mockResolvedValue(routeLeaving("via-fuel", 1));
    const view = await render(<NavigationScreen />);
    await fix();
    const threatAnnouncements = (): number =>
      announce.mock.calls.filter(([message]) =>
        message.startsWith("1 threat area on this trip could not be avoided"),
      ).length;
    expect(threatAnnouncements()).toBe(1);

    await addFuelStop();

    expect(useRouteStore.getState().activeRoute?.id).toBe("via-fuel");
    expect(threatAnnouncements()).toBe(2);
    announce.mockRestore();
    await view.unmount();
  });

  it("says it when the recalculated route is no better", async () => {
    useRouteStore.getState().setRoute(routeLeaving(ROUTE_ID, 1));
    useRouteStore.getState().startNavigation();
    mockOffRoute = true;
    mockCalculate.mockResolvedValue(routeLeaving("recalculated", 1));
    const view = await render(<NavigationScreen />);
    await fix();

    await fireEvent.press(screen.getByTestId("reroute-btn"));
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(spoken()).toContain(THREAT_PROMPT);
    await view.unmount();
  });

  it('says only "Route updated" when the reroute avoids more areas', async () => {
    useRouteStore.getState().setRoute(routeLeaving(ROUTE_ID, "all"));
    useRouteStore.getState().startNavigation();
    mockCalculate.mockResolvedValue(routeLeaving("via-fuel", 1));
    const view = await render(<NavigationScreen />);
    await fix();
    expect(screen.getByTestId("unavoided-threats")).toBeTruthy();

    await addFuelStop();

    expect(spoken()).not.toContain(THREAT_PROMPT);
    expect(routeUpdatedCount()).toBe(1);
    // Still shown: the new route leaves one area unavoided.
    expect(screen.getByTestId("unavoided-threats")).toHaveTextContent(
      /^1 threat area on this trip could not be avoided/,
    );
    await view.unmount();
  });
});

/**
 * The route preview says out loud when cached threat data is stale (#381).
 *
 * The notice's wording and when it shows are covered by
 * ThreatFreshness.test.tsx. These tests assert a screen-reader user is TOLD:
 * accessibilityLiveRegion is Android-only, and iOS VoiceOver does not announce
 * a view just because it appeared. The announcement is queued, because the
 * dropped-stop and unavoided-threat notices announce on this screen too and a
 * plain announcement on iOS cuts off the one already speaking.
 */

import { act, render } from "@testing-library/react-native";
import { AccessibilityInfo, Platform } from "react-native";

import RoutePreviewScreen from "@/app/route-preview/index";
import { useRouteStore } from "@/stores/useRouteStore";
import { useThreatStore } from "@/stores/useThreatStore";

import type { Route } from "@bugrout/shared";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));
jest.mock("@/components/map/BugroutMap", () => {
  const { View } = jest.requireActual<{
    View: React.ComponentType<{ testID?: string }>;
  }>("react-native");
  return { BugroutMap: () => <View testID="mock-map" /> };
});
jest.mock("@/components/map/ThreatOverlay", () => ({
  ThreatOverlay: () => null,
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const ROUTE: Route = {
  id: "r",
  geometry: "",
  coordinates: [
    { lat: 39.0, lng: -76.05 },
    { lat: 39.0, lng: -75.9 },
  ],
  distance: 15_000,
  duration: 900,
  legs: [],
  summary: "MD 32",
};

/** The queued announcement. React Native's jest preset mocks it already, so
 * the calls accumulate across tests unless cleared. */
function spyOnQueued(): jest.SpyInstance<
  void,
  [string, { queue?: boolean | undefined }]
> {
  const spy = jest
    .spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions")
    .mockImplementation(jest.fn());
  spy.mockClear();
  return spy;
}

/** The plain, interrupting announcement. */
function spyOnPlain(): jest.SpyInstance<void, [string]> {
  const spy = jest
    .spyOn(AccessibilityInfo, "announceForAccessibility")
    .mockImplementation(jest.fn());
  spy.mockClear();
  return spy;
}

/**
 * The stale-data notice's messages among a spy's calls.
 *
 * @param spy - Either announcement spy.
 * @returns The announced messages that are the stale-data notice.
 */
function staleCalls(spy: {
  mock: { calls: [string, ...unknown[]][] };
}): string[] {
  return spy.mock.calls
    .map(([message]) => message)
    .filter((message) => message.includes("last updated"));
}

beforeEach(() => {
  jest.spyOn(Date, "now").mockReturnValue(NOW);
  useRouteStore.getState().clearRoute();
  useRouteStore.getState().setRoute(ROUTE);
  useThreatStore.setState({
    threatZones: [],
    avoidanceEnabled: true,
    failedSources: {},
    dataAsOf: {},
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the stale-threat notice on the route preview", () => {
  it("is an alert, as the other notices on this screen are", async () => {
    useThreatStore.setState({ dataAsOf: { usfs: NOW - 3 * DAY } });

    const screen = await render(<RoutePreviewScreen />);
    const notice = screen.getByTestId("threat-stale");
    expect(notice.props.accessibilityRole).toBe("alert");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
  });

  it("says it out loud, queued, once", async () => {
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ dataAsOf: { usfs: NOW - 3 * DAY } });

    const screen = await render(<RoutePreviewScreen />);
    expect(queued).toHaveBeenCalledWith(
      "Fire perimeters last updated 3 days ago; this route may not avoid current threats",
      { queue: true },
    );
    expect(staleCalls(queued)).toHaveLength(1);
    expect(staleCalls(plain)).toHaveLength(0);

    // A re-render and an unrelated store write say nothing more.
    await screen.rerender(<RoutePreviewScreen />);
    await act(() => {
      useRouteStore.getState().setFuelRange(120_000);
    });
    expect(staleCalls(queued)).toHaveLength(1);
  });

  it("announces again when another source goes stale", async () => {
    const queued = spyOnQueued();
    useThreatStore.setState({ dataAsOf: { usfs: NOW - 3 * DAY } });

    await render(<RoutePreviewScreen />);
    await act(() => {
      useThreatStore.setState({
        dataAsOf: { usfs: NOW - 3 * DAY, nws: NOW - 5 * HOUR },
      });
    });
    expect(staleCalls(queued)).toHaveLength(2);
    expect(queued).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Weather alerts last updated 5 hours ago and/),
      { queue: true },
    );
  });

  it("queues behind the dropped-stop and unavoided-threat notices", async () => {
    // All three can show for one route. None of their announcements may be
    // the plain one, which on iOS interrupts whatever is speaking (#383).
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useRouteStore.getState().setRoute({ ...ROUTE, unavoidedThreats: 2 });
    useRouteStore.getState().setDroppedStops([
      {
        type: "fuel",
        reason: "routing-failed",
        name: "Shell",
        detourMeters: null,
      },
    ]);
    useThreatStore.setState({ dataAsOf: { usfs: NOW - 3 * DAY } });

    const screen = await render(<RoutePreviewScreen />);
    expect(screen.getByTestId("dropped-stops")).toBeTruthy();
    expect(screen.getByTestId("unavoided-threats")).toBeTruthy();
    expect(screen.getByTestId("threat-stale")).toBeTruthy();
    expect(staleCalls(queued)).toHaveLength(1);
    expect(queued).toHaveBeenCalledTimes(3);
    expect(plain).not.toHaveBeenCalled();
  });

  it("makes the plain announcement on web, which has no queued one", async () => {
    // react-native-web's AccessibilityInfo has no
    // announceForAccessibilityWithOptions; calling it there throws.
    jest.replaceProperty(Platform, "OS", "web");
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ dataAsOf: { usfs: NOW - 3 * DAY } });

    await render(<RoutePreviewScreen />);
    expect(staleCalls(queued)).toHaveLength(0);
    expect(staleCalls(plain)).toHaveLength(1);
  });

  it("says nothing, on screen or out loud, while the data is current", async () => {
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ dataAsOf: { usfs: NOW - HOUR } });

    const screen = await render(<RoutePreviewScreen />);
    expect(screen.queryByTestId("threat-stale")).toBeNull();
    expect(staleCalls(queued)).toHaveLength(0);
    expect(staleCalls(plain)).toHaveLength(0);
  });
});

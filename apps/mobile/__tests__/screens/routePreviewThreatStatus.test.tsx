/**
 * The route preview says out loud when a threat refresh failed (#411).
 *
 * The notice's wording is covered by ThreatStatusNotice.test.tsx. These tests
 * assert a screen-reader user is TOLD: accessibilityLiveRegion is Android-only,
 * and iOS VoiceOver does not announce a view just because it appeared. The
 * announcement is queued, because the dropped-stop, unavoided-threat and
 * stale-data notices announce on this screen too, and a plain announcement on
 * iOS cuts off the one already speaking.
 */

import { act, render } from "@testing-library/react-native";
import { AccessibilityInfo, Platform } from "react-native";

import RoutePreviewScreen from "@/app/route-preview/index";
import { ResourceFilterBar } from "@/components/map/ResourceFilterBar";
import { useRouteStore } from "@/stores/useRouteStore";
import { useThreatStore } from "@/stores/useThreatStore";

import type { Route, ThreatZone } from "@bugrout/shared";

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

const DAY = 24 * 3_600_000;
const NOW = 1_800_000_000_000;

const FIRE_FAILED =
  "Couldn't update fire perimeters; this route may not avoid current threats";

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

/** A fire area the route runs through. */
const NEARBY_FIRE: ThreatZone = {
  id: "fire",
  type: "wildfire",
  severity: "severe",
  headline: "Fire near MD 32",
  description: "",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [-76.1, 38.9],
        [-75.8, 38.9],
        [-75.8, 39.1],
        [-76.1, 39.1],
        [-76.1, 38.9],
      ],
    ],
  },
  source: "usfs",
  fetchedAt: NOW,
  expiresAt: null,
};

/** The queued announcement, with calls from earlier tests cleared. */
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
 * The failed-refresh notice's messages among a spy's calls.
 *
 * @param spy - Either announcement spy.
 * @returns The announced messages that are the failed-refresh notice.
 */
function failedCalls(spy: {
  mock: { calls: [string, ...unknown[]][] };
}): string[] {
  return spy.mock.calls
    .map(([message]) => message)
    .filter((message) => message.startsWith("Couldn't update"));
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

describe("the failed-refresh notice on the route preview", () => {
  it("is an alert, as the other notices on this screen are", async () => {
    useThreatStore.setState({ failedSources: { usfs: true } });

    const screen = await render(<RoutePreviewScreen />);
    const notice = screen.getByTestId("threat-status");
    expect(notice.props.accessibilityRole).toBe("alert");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
  });

  it("says it out loud, queued, once", async () => {
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ failedSources: { usfs: true } });

    const screen = await render(<RoutePreviewScreen />);
    expect(queued).toHaveBeenCalledWith(FIRE_FAILED, { queue: true });
    expect(failedCalls(queued)).toHaveLength(1);
    expect(failedCalls(plain)).toHaveLength(0);

    // A re-render and an unrelated store write say nothing more.
    await screen.rerender(<RoutePreviewScreen />);
    await act(() => {
      useRouteStore.getState().setFuelRange(120_000);
    });
    expect(failedCalls(queued)).toHaveLength(1);
  });

  it("announces again when another source fails", async () => {
    const queued = spyOnQueued();
    useThreatStore.setState({ failedSources: { usfs: true } });

    await render(<RoutePreviewScreen />);
    await act(() => {
      useThreatStore.setState({ failedSources: { nws: true, usfs: true } });
    });
    expect(failedCalls(queued)).toEqual([
      FIRE_FAILED,
      "Couldn't update weather alerts and fire perimeters; this route may not avoid current threats",
    ]);
  });

  it("shows all five, worst first, and announces in that order", async () => {
    // All five can show for one route (#382). None of the announcements may be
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
    useThreatStore.setState({
      threatZones: [NEARBY_FIRE],
      failedSources: { usfs: true },
      dataAsOf: { nws: NOW - 3 * DAY },
    });

    const screen = await render(<RoutePreviewScreen />);
    const tree = JSON.stringify(screen.toJSON());
    const positions = [
      "unavoided-threats",
      "Route passes near",
      "threat-status",
      "threat-stale",
      "dropped-stops",
    ].map((mark) => tree.indexOf(mark));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // The panel scrolls, so it must not hide that there is more below.
    expect(tree).not.toContain('"showsVerticalScrollIndicator":false');
    expect(failedCalls(queued)).toHaveLength(1);
    expect(plain).not.toHaveBeenCalled();
    // iOS speaks a queue in call order, so this is what a VoiceOver user
    // hears, and it must follow the notices' order on the screen. The threat
    // warning box is rendered only; it does not announce.
    const heard = queued.mock.calls.map(([message]) => message);
    expect(heard).toHaveLength(4);
    expect(heard[0]).toMatch(
      /^2 threat areas on this trip could not be avoided/,
    );
    expect(heard[1]).toBe(FIRE_FAILED);
    expect(heard[2]).toMatch(/^Weather alerts last updated 3 days ago/);
    expect(heard[3]).toMatch(/^No fuel stop on this route/);
  });

  it("makes the plain announcement on web, which has no queued one", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ failedSources: { usfs: true } });

    await render(<RoutePreviewScreen />);
    expect(failedCalls(queued)).toHaveLength(0);
    expect(failedCalls(plain)).toEqual([FIRE_FAILED]);
  });

  it("says nothing, on screen or out loud, while every source is current", async () => {
    const queued = spyOnQueued();
    const plain = spyOnPlain();

    const screen = await render(<RoutePreviewScreen />);
    expect(screen.queryByTestId("threat-status")).toBeNull();
    expect(failedCalls(queued)).toHaveLength(0);
    expect(failedCalls(plain)).toHaveLength(0);
  });
});

describe("the failed-refresh notice on the map", () => {
  it("is shown but not announced, which is a separate decision", async () => {
    const queued = spyOnQueued();
    const plain = spyOnPlain();
    useThreatStore.setState({ failedSources: { usfs: true } });

    const screen = await render(<ResourceFilterBar />);
    const notice = screen.getByTestId("threat-status");
    expect(notice).toHaveTextContent(
      "Couldn't update fire perimeters; threats shown may be out of date",
    );
    expect(notice.props.accessibilityRole).toBeUndefined();
    expect(failedCalls(queued)).toHaveLength(0);
    expect(failedCalls(plain)).toHaveLength(0);
  });
});

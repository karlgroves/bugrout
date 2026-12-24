/**
 * The "Advisory Only" badge and the online/offline indicator stay on the
 * navigation screen (#308).
 *
 * Both are mandatory UX constraints (CLAUDE.md). The Detox suite cannot force
 * the emulator offline, so the Offline state is driven here, from the network
 * layer through `useConnectivityTracking` to the screen.
 */

import { act, render } from "@testing-library/react-native";

import NavigationScreen from "@/app/navigation/[routeId]";
import { DISCLAIMER_SHORT } from "@/constants/legal";
import { useConnectivityTracking } from "@/hooks/useConnectivityTracking";
import * as Network from "@/platform/network";
import { useConnectivityStore } from "@/stores/useConnectivityStore";
import { useRouteStore } from "@/stores/useRouteStore";

import type { Route } from "@bugrout/shared";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ routeId: "safety-indicators" }),
}));

jest.mock("@/services/navigation/NavigationController", () => ({
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  release: () => Promise.resolve(),
  isActive: () => false,
  updateRoute: jest.fn(),
}));

jest.mock("@/components/navigation/RouteBody", () => ({
  RouteBody: () => null,
}));

jest.mock("@/hooks/useBattery", () => ({
  useBattery: () => ({
    level: 1,
    percent: 100,
    isCharging: false,
    isLow: false,
    isCritical: false,
  }),
}));

jest.mock("@/platform/network", () => ({
  getNetworkStateAsync: jest.fn(),
  addNetworkStateListener: jest.fn(),
}));

const ONLINE = { isConnected: true, isInternetReachable: true };
const OFFLINE = { isConnected: false, isInternetReachable: false };

const ROUTE: Route = {
  id: "safety-indicators",
  summary: "via Route 1",
  geometry: "",
  coordinates: [
    { lat: 39.0, lng: -76.6 },
    { lat: 39.1, lng: -76.6 },
  ],
  distance: 11000,
  duration: 600,
  legs: [{ distance: 11000, duration: 600, maneuvers: [] }],
};

/** The screen beside the connectivity hook the root layout mounts. */
function TrackedNavigation(): React.JSX.Element {
  useConnectivityTracking();
  return <NavigationScreen />;
}

let emit: (state: Network.NetworkState) => void;

beforeEach(() => {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue(ONLINE);
  jest
    .mocked(Network.addNetworkStateListener)
    .mockImplementation((listener) => {
      emit = listener;
      return { remove: jest.fn() };
    });
  useConnectivityStore.setState({ isOnline: true });
  useRouteStore.getState().clearRoute();
  useRouteStore.getState().setRoute(ROUTE);
  useRouteStore.getState().startNavigation();
});

describe("navigation screen safety indicators (#308)", () => {
  it.each(["map", "directions"] as const)(
    "shows the advisory badge and the online indicator in the %s view, off route too",
    async (view) => {
      useRouteStore.getState().setRouteView(view);
      useRouteStore.getState().setDeviated(true);

      const screen = await render(<TrackedNavigation />);

      expect(screen.getByText("ADVISORY ONLY")).toBeTruthy();
      expect(screen.getByLabelText(DISCLAIMER_SHORT)).toBeTruthy();
      expect(screen.getByLabelText("Connected to internet")).toBeTruthy();
      expect(screen.getByText("Live")).toBeTruthy();
    },
  );

  it("reads Offline when the trip starts with no network", async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue(OFFLINE);

    const screen = await render(<TrackedNavigation />);

    expect(screen.getByLabelText("Offline mode")).toBeTruthy();
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.queryByText("Live")).toBe(null);
  });

  it.each([
    ["the connection drops", OFFLINE],
    [
      "the internet becomes unreachable",
      { isConnected: true, isInternetReachable: false },
    ],
  ])("switches to Offline mid-trip when %s", async (_name, state) => {
    const screen = await render(<TrackedNavigation />);
    expect(screen.getByText("Live")).toBeTruthy();

    await act(() => {
      emit(state);
    });

    expect(screen.getByLabelText("Offline mode")).toBeTruthy();
    expect(screen.queryByText("Live")).toBe(null);
    expect(screen.getByText("ADVISORY ONLY")).toBeTruthy();
  });
});

/**
 * A tap on the map hands its point to the destination picker through the map
 * store, never as route params (#307).
 *
 * The point used to travel as `pinLat`/`pinLng` params, and route params are
 * also a `bugrout://destination` deep link, so any app or web page could open
 * the picker with a destination already chosen. The picker no longer reads
 * them (see destinationThreeTap.test.tsx).
 */

import { act, render } from "@testing-library/react-native";

import MapScreen from "@/app/(tabs)/index";
import { useMapStore } from "@/stores/useMapStore";
import { useRouteStore } from "@/stores/useRouteStore";

import type { LatLng, Route } from "@bugrout/shared";

jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual<Record<string, unknown>>(
    "react-native-reanimated/mock",
  ),
  __esModule: true,
}));

const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("@/services/navigation/NavigationController", () => ({
  stop: jest.fn(),
}));
jest.mock("@/hooks/useReducedMotion", () => ({ useReducedMotion: () => true }));
jest.mock("@/hooks/useLocation", () => ({
  useLocation: () => ({
    position: null,
    getPosition: jest.fn(),
    locationError: null,
  }),
}));
jest.mock("@/hooks/useDataSync", () => ({ useDataSync: jest.fn() }));
// Keeps the screen's onMapPress so a test can tap the map.
let mockOnMapPress: ((point: LatLng) => void) | undefined;
jest.mock("@/components/map/BugroutMap", () => ({
  BugroutMap: ({
    onMapPress,
  }: {
    onMapPress?: (point: LatLng) => void;
  }): null => {
    mockOnMapPress = onMapPress;
    return null;
  },
}));
jest.mock("@/components/map/ThreatOverlay", () => ({
  ThreatOverlay: () => null,
}));
jest.mock("@/components/map/ResourceMarkers", () => ({
  ResourceMarkers: () => null,
}));
jest.mock("@/components/map/ScenarioChips", () => ({
  ScenarioChips: () => null,
}));
jest.mock("@/components/map/ResourceFilterBar", () => ({
  ResourceFilterBar: () => null,
}));
jest.mock("@/components/common/DownloadGuide", () => ({
  DownloadGuide: () => null,
}));
jest.mock("@/platform/haptics", () => ({ impact: jest.fn() }));

const mockStale = jest.fn(() => false);
jest.mock("@/services/tiles/TileVersions", () => ({
  isRegionStale: () => mockStale(),
}));

const ROUTE: Route = {
  id: "route-1",
  summary: "North Calvert Street",
  geometry: "",
  coordinates: [],
  distance: 4000,
  duration: 360,
  legs: [],
};

const TAPPED = { lat: 39.123456, lng: -76.654321 };

/** Tap the map at a point, through the handler the screen gave it. */
async function tapMap(point: LatLng): Promise<void> {
  if (!mockOnMapPress) throw new Error("the map has no onMapPress");
  const onMapPress = mockOnMapPress;
  await act(async () => {
    onMapPress(point);
    await Promise.resolve();
  });
}

beforeEach(() => {
  mockPush.mockReset();
  mockOnMapPress = undefined;
  useRouteStore.getState().clearRoute();
  useMapStore.getState().setTilesLoaded(true);
  useMapStore.getState().setDroppedPin(null);
});

describe("Map tab — tapping the map", () => {
  it("hands the point to the picker through the store, with no route params", async () => {
    await render(<MapScreen />);
    await tapMap(TAPPED);

    expect(useMapStore.getState().droppedPin).toEqual(TAPPED);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/destination");
  });

  it("does nothing during a trip", async () => {
    useRouteStore.getState().setRoute(ROUTE);
    useRouteStore.getState().startNavigation();
    await render(<MapScreen />);
    await tapMap(TAPPED);

    expect(useMapStore.getState().droppedPin).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

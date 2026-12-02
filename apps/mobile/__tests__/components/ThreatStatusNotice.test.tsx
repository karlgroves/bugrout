/**
 * The map and route preview say when threat data couldn't be updated (#288),
 * so no warning box never reads as a confirmed-clear route.
 */
import { render } from "@testing-library/react-native";

import { ResourceFilterBar } from "@/components/map/ResourceFilterBar";
import {
  floodUnavailableMessage,
  threatStatusMessage,
} from "@/components/map/ThreatStatusNotice";
import { RouteThreatWarnings } from "@/components/routing/RouteThreatWarnings";
import { useThreatStore } from "@/stores/useThreatStore";

import type { ThreatZone } from "@bugrout/shared";

describe("threatStatusMessage", () => {
  it("says nothing while every source is current", () => {
    expect(threatStatusMessage({}, "map")).toBeNull();
    expect(
      threatStatusMessage({ nws: false, usfs: false }, "route"),
    ).toBeNull();
  });

  it("names each failed source", () => {
    expect(threatStatusMessage({ usfs: true }, "map")).toBe(
      "Couldn't update fire perimeters; threats shown may be out of date",
    );
    expect(threatStatusMessage({ nws: true, usfs: true }, "route")).toBe(
      "Couldn't update weather alerts and fire perimeters; this route may not avoid current threats",
    );
  });
});

describe("RouteThreatWarnings — threat data status", () => {
  it("warns on a route with no threats when a feed failed", async () => {
    useThreatStore.setState({ failedSources: { usfs: true } });
    const screen = await render(<RouteThreatWarnings threats={[]} />);
    const notice = screen.getByTestId("threat-status");
    expect(notice).toHaveTextContent(
      "Couldn't update fire perimeters; this route may not avoid current threats",
    );
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
  });

  it("renders nothing for a clear route with current data", async () => {
    useThreatStore.setState({ failedSources: { nws: false, usfs: false } });
    const screen = await render(<RouteThreatWarnings threats={[]} />);
    expect(screen.queryByTestId("threat-status")).toBeNull();
    expect(screen.toJSON()).toBeNull();
  });
});

/** A loaded FEMA flood zone. */
const FLOOD_ZONE: ThreatZone = {
  id: "fema-md-0",
  type: "flood",
  severity: "moderate",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [-76.6, 39.2],
        [-76.5, 39.2],
        [-76.5, 39.3],
        [-76.6, 39.2],
      ],
    ],
  },
  headline: "FEMA Flood Zone AE",
  description: "",
  source: "fema",
  fetchedAt: 0,
  expiresAt: null,
};

describe("floodUnavailableMessage (#309)", () => {
  it("says flood data is unavailable when no flood zone is loaded", () => {
    expect(floodUnavailableMessage([], {})).toBe(
      "Flood data unavailable offline",
    );
  });

  it("says nothing once flood zones are loaded", () => {
    expect(floodUnavailableMessage([FLOOD_ZONE], {})).toBeNull();
  });

  it("leaves a failed flood load to the threat status line", () => {
    expect(floodUnavailableMessage([], { fema: true })).toBeNull();
  });
});

describe("the flood layer's unavailable line (#309)", () => {
  it("shows on the map when the region has no flood data", async () => {
    useThreatStore.setState({ threatZones: [], failedSources: {} });
    const screen = await render(<ResourceFilterBar />);
    const notice = screen.getByTestId("flood-unavailable");
    expect(notice).toHaveTextContent("Flood data unavailable offline");
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
  });

  it("is not added to the route preview's notice stack", async () => {
    useThreatStore.setState({ threatZones: [], failedSources: {} });
    const screen = await render(<RouteThreatWarnings threats={[]} />);
    expect(screen.queryByTestId("flood-unavailable")).toBeNull();
  });
});

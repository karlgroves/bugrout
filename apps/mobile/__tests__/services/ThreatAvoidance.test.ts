import { RouteUnavailableError } from "@/services/routing/RouteUnavailable";
import {
  MAX_AVOIDANCE_RINGS,
  threatsToAvoidancePolygons,
  routeIntersectsThreat,
} from "@/services/routing/ThreatAvoidance";

import type { ThreatZone } from "@bugrout/shared";

const makeThreat = (
  type: ThreatZone["type"],
  coords: number[][][],
): ThreatZone => ({
  id: `test-${type}`,
  type,
  severity: "severe",
  geometry: { type: "Polygon", coordinates: coords },
  headline: `Test ${type}`,
  description: "",
  source: "nws",
  fetchedAt: Date.now(),
  expiresAt: null,
});

// A square polygon around a small area
const squarePolygon: number[][][] = [
  [
    [-122.5, 37.5],
    [-122.5, 38.0],
    [-122.0, 38.0],
    [-122.0, 37.5],
    [-122.5, 37.5],
  ],
];

describe("threatsToAvoidancePolygons", () => {
  it("converts wildfire threats to polygons", () => {
    const threats = [makeThreat("wildfire", squarePolygon)];
    const polygons = threatsToAvoidancePolygons(threats);
    expect(polygons).toHaveLength(1);
    expect(polygons[0]!.type).toBe("Polygon");
  });

  it("converts flood threats to polygons", () => {
    const threats = [makeThreat("flood", squarePolygon)];
    const polygons = threatsToAvoidancePolygons(threats);
    expect(polygons).toHaveLength(1);
  });

  it("filters out weather threats (only avoid fire and flood)", () => {
    const threats = [makeThreat("weather", squarePolygon)];
    const polygons = threatsToAvoidancePolygons(threats);
    expect(polygons).toHaveLength(0);
  });

  it("avoids every part of a MultiPolygon, not just the first", () => {
    const polygons = threatsToAvoidancePolygons([multiPartFire]);
    expect(polygons).toHaveLength(2);
    expect(polygons.map((p) => p.coordinates)).toEqual([
      squarePolygon,
      secondPart,
    ]);
  });
});

// A second, disjoint square well east of `squarePolygon`.
const secondPart: number[][][] = [
  [
    [-121.5, 37.5],
    [-121.5, 38.0],
    [-121.0, 38.0],
    [-121.0, 37.5],
    [-121.5, 37.5],
  ],
];

const multiPartFire: ThreatZone = {
  id: "multi",
  type: "wildfire",
  severity: "severe",
  geometry: {
    type: "MultiPolygon",
    coordinates: [squarePolygon, secondPart],
  },
  headline: "Multi",
  description: "",
  source: "usfs",
  fetchedAt: Date.now(),
  expiresAt: null,
};

describe("routeIntersectsThreat", () => {
  const threat = makeThreat("wildfire", squarePolygon);

  it("returns true when route passes through threat zone", () => {
    const route = [
      { lat: 37.7, lng: -122.3 }, // Inside the polygon
    ];
    expect(routeIntersectsThreat(route, threat)).toBe(true);
  });

  it("returns false when route is outside threat zone", () => {
    const route = [
      { lat: 36.0, lng: -120.0 },
      { lat: 36.1, lng: -120.1 },
    ];
    expect(routeIntersectsThreat(route, threat)).toBe(false);
  });

  it("returns false for empty route", () => {
    expect(routeIntersectsThreat([], threat)).toBe(false);
  });

  it("detects a route through the second part of a MultiPolygon", () => {
    const route = [{ lat: 37.7, lng: -121.3 }]; // inside secondPart only
    expect(routeIntersectsThreat(route, multiPartFire)).toBe(true);
  });
});

/** A fire whose MultiPolygon holds `parts` copies of `squarePolygon`. */
function fireWithParts(parts: number): ThreatZone {
  return {
    ...multiPartFire,
    id: `parts-${String(parts)}`,
    geometry: {
      type: "MultiPolygon",
      coordinates: Array.from({ length: parts }, () => squarePolygon),
    },
  };
}

describe("threatsToAvoidancePolygons ring cap (#305)", () => {
  it("routes around every part up to the cap", () => {
    expect(
      threatsToAvoidancePolygons([fireWithParts(MAX_AVOIDANCE_RINGS)]),
    ).toHaveLength(MAX_AVOIDANCE_RINGS);
  });

  it("refuses past the cap rather than dropping threats", () => {
    let thrown: unknown;
    try {
      threatsToAvoidancePolygons([
        fireWithParts(MAX_AVOIDANCE_RINGS),
        makeThreat("flood", squarePolygon),
      ]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(RouteUnavailableError);
    expect((thrown as RouteUnavailableError).reason).toBe("too_many_threats");
  });

  it("counts only the parts that would be sent", () => {
    // One unreadable part on top of a full cap: it is never sent, so it
    // must not tip the request into a refusal.
    const fire = fireWithParts(MAX_AVOIDANCE_RINGS);
    const unreadable = {
      ...fire,
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          ...(fire.geometry.coordinates as number[][][][]),
          [[[Number.NaN, 0]]],
        ],
      },
    } as ThreatZone;
    expect(threatsToAvoidancePolygons([unreadable])).toHaveLength(
      MAX_AVOIDANCE_RINGS,
    );
  });

  it("does not count weather zones, which are never avoided", () => {
    const weather = { ...fireWithParts(MAX_AVOIDANCE_RINGS), type: "weather" };
    expect(
      threatsToAvoidancePolygons([
        weather as ThreatZone,
        makeThreat("flood", squarePolygon),
      ]),
    ).toHaveLength(1);
  });
});

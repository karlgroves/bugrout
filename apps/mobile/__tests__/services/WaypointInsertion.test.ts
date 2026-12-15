/**
 * Tests for the waypoint insertion route sampling logic, run against the
 * module's own sampleRoute rather than a copy of it (#308).
 * They do not touch SQLite.
 */

import { sampleRoute } from "@/services/routing/WaypointInsertion";

import type { LatLng } from "@bugrout/shared";

describe("sampleRoute", () => {
  it("returns empty array for empty route", () => {
    expect(sampleRoute([], 5000)).toEqual([]);
  });

  it("returns single point for single-point route", () => {
    const point = { lat: 37.0, lng: -122.0 };
    const samples = sampleRoute([point], 5000);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toEqual(point);
  });

  it("always includes first and last points", () => {
    const route: LatLng[] = [
      { lat: 37.0, lng: -122.0 },
      { lat: 37.1, lng: -122.0 },
      { lat: 37.2, lng: -122.0 },
      { lat: 37.3, lng: -122.0 },
    ];
    const samples = sampleRoute(route, 5000);
    expect(samples[0]).toEqual(route[0]);
    expect(samples[samples.length - 1]).toEqual(route[route.length - 1]);
  });

  it("samples fewer points with larger interval", () => {
    const route: LatLng[] = [];
    for (let i = 0; i <= 10; i++) {
      route.push({ lat: 37.0 + i * 0.1, lng: -122.0 });
    }
    // Neighbouring points are ~11.1 km apart. A 5 km interval keeps every
    // point; a 50 km one keeps the start, the point where the accumulated
    // distance first passes 50 km (index 5, ~55.6 km), and index 10, where it
    // passes 50 km again after resetting.
    const denseSamples = sampleRoute(route, 5000);
    const sparseSamples = sampleRoute(route, 50000);
    expect(denseSamples).toEqual(route);
    expect(sparseSamples).toEqual([route[0], route[5], route[10]]);
  });
});

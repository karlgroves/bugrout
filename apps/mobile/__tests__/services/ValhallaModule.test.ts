/**
 * Tests for Valhalla polyline decoding, run against ValhallaModule's own
 * decodePolyline rather than a copy of it (#308). No HTTP server is called.
 */

import { decodePolyline } from "@/services/valhalla/ValhallaModule";

/**
 * Google's documented example polyline. Google encodes at 1e5 and gets
 * (38.5, -120.2), (40.7, -120.95), (43.252, -126.453); Valhalla's precision
 * is 1e6, so this decoder reads the same characters as values 10x smaller.
 */
const GOOGLE_EXAMPLE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

describe("decodePolyline", () => {
  it("decodes an empty string to empty array", () => {
    expect(decodePolyline("")).toEqual([]);
  });

  it("decodes each point at 1e6 precision, accumulating the deltas", () => {
    const coords = decodePolyline(GOOGLE_EXAMPLE);
    expect(coords).toHaveLength(3);
    const expected = [
      { lat: 3.85, lng: -12.02 },
      { lat: 4.07, lng: -12.095 },
      { lat: 4.3252, lng: -12.6453 },
    ];
    // Rounded to the encoding's own precision, so float noise cannot fail it.
    const rounded = coords.map(({ lat, lng }) => ({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
    }));
    expect(rounded).toEqual(expected);
  });

  it("handles single-point polyline", () => {
    const coords = decodePolyline("_p~iF~ps|U");
    expect(coords).toHaveLength(1);
    expect(coords[0]?.lat).toBeCloseTo(3.85, 6);
    expect(coords[0]?.lng).toBeCloseTo(-12.02, 6);
  });
});

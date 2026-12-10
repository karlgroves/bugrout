import {
  loadFloodZones,
  parseFloodFeatures,
} from "@/services/threats/FEMAService";

const mockGetDownloadedRegion = jest.fn();
jest.mock("@/db/queries/regions", () => ({
  getDownloadedRegion: (...args: unknown[]) =>
    mockGetDownloadedRegion(...args) as unknown,
}));

const mockGetInfoAsync = jest.fn();
const mockReadAsStringAsync = jest.fn();
jest.mock("@/platform/fileSystem", () => ({
  getInfoAsync: (...args: unknown[]) => mockGetInfoAsync(...args) as unknown,
  readAsStringAsync: (...args: unknown[]) =>
    mockReadAsStringAsync(...args) as unknown,
}));

describe("parseFloodFeatures", () => {
  const features = [
    {
      type: "Feature" as const,
      properties: { FLD_ZONE: "AE", ZONE_SUBTY: "Floodway" },
      geometry: {
        type: "Polygon" as const,
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature" as const,
      properties: { FLD_ZONE: "VE", STATIC_BFE: 12 },
      geometry: {
        type: "Polygon" as const,
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: "Feature" as const,
      properties: { FLD_ZONE: "X" }, // Low risk — should be filtered out
      geometry: {
        type: "Polygon" as const,
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
    },
  ];

  it("filters to high-risk zones only", () => {
    const result = parseFloodFeatures(features, "ca");
    expect(result).toHaveLength(2); // AE and VE, not X
  });

  it("marks coastal zones as severe", () => {
    const result = parseFloodFeatures(features, "ca");
    const coastal = result.find((t) => t.headline.includes("VE"));
    expect(coastal?.severity).toBe("severe");
  });

  it("marks riverine zones as moderate", () => {
    const result = parseFloodFeatures(features, "ca");
    const riverine = result.find((t) => t.headline.includes("AE"));
    expect(riverine?.severity).toBe("moderate");
  });

  it("includes BFE in description when ZONE_SUBTY is present", () => {
    const featuresWithSubtype = [
      {
        type: "Feature" as const,
        properties: { FLD_ZONE: "VE", ZONE_SUBTY: "Coastal", STATIC_BFE: 12 },
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        },
      },
    ];
    const result = parseFloodFeatures(featuresWithSubtype, "ca");
    expect(result[0]!.description).toContain("BFE: 12 ft");
    expect(result[0]!.description).toContain("Coastal");
  });

  it("sets source to fema and expiresAt to null", () => {
    const result = parseFloodFeatures(features, "ca");
    expect(result.length).toBeGreaterThan(0);
    for (const t of result) {
      expect(t.source).toBe("fema");
      expect(t.expiresAt).toBeNull();
      expect(t.type).toBe("flood");
    }
  });
});

/** A high-risk flood zone feature, as the pipeline would package it. */
const ZONE_AE = {
  type: "Feature",
  properties: { FLD_ZONE: "AE" },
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
};

describe("loadFloodZones — placeholder flood data (#309)", () => {
  beforeEach(() => {
    mockGetDownloadedRegion.mockResolvedValue({
      id: "md",
      pmtilesPath: "file:///docs/tiles/md/md.pmtiles",
    });
    mockGetInfoAsync.mockResolvedValue({ exists: true });
    mockReadAsStringAsync.mockReset();
  });

  it("reads the flood file stored beside the region's tiles", async () => {
    mockReadAsStringAsync.mockResolvedValue(
      JSON.stringify({ type: "FeatureCollection", features: [ZONE_AE] }),
    );
    const zones = await loadFloodZones("md");
    expect(mockReadAsStringAsync).toHaveBeenCalledWith(
      "file:///docs/tiles/md/md.flood.geojson",
    );
    expect(zones).toHaveLength(1);
    expect(zones[0]!.source).toBe("fema");
  });

  it("loads no zones from a file the pipeline marked as a placeholder", async () => {
    mockReadAsStringAsync.mockResolvedValue(
      JSON.stringify({
        type: "FeatureCollection",
        "bugrout:placeholder": true,
        features: [ZONE_AE],
      }),
    );
    await expect(loadFloodZones("md")).resolves.toEqual([]);
  });

  it("loads no zones, and does not reject, from an older package's unmarked empty file", async () => {
    mockReadAsStringAsync.mockResolvedValue(
      '{"type":"FeatureCollection","features":[]}',
    );
    await expect(loadFloodZones("md")).resolves.toEqual([]);
  });

  it("loads no zones when the region has no flood file", async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: false });
    await expect(loadFloodZones("md")).resolves.toEqual([]);
    expect(mockReadAsStringAsync).not.toHaveBeenCalled();
  });

  it("rejects a flood file it cannot parse, rather than reporting no zones", async () => {
    mockReadAsStringAsync.mockResolvedValue("{not json");
    await expect(loadFloodZones("md")).rejects.toThrow();
  });
});

/**
 * The resource feeds are bounded like the threat feeds (#305): the shelter and
 * Overpass bodies are read through the same size cap, and the names cached
 * from FEMA shelters and USGS water sites are cut to a fixed length, because
 * they are stored in SQLite and shown on the map.
 */
import { overpassQuery } from "@/services/osm/overpass";
import { fetchShelters } from "@/services/resources/ShelterService";
import { fetchWaterSources } from "@/services/resources/USGSService";
import { MAX_NAME_CHARS } from "@/utils/feedBounds";

const mockDeleteResourcesByType = jest.fn().mockResolvedValue(undefined);
const mockUpsertResourcePoints = jest.fn().mockResolvedValue(undefined);
jest.mock("@/db/queries/resources", () => ({
  deleteResourcesByType: (...args: unknown[]) =>
    mockDeleteResourcesByType(...args) as unknown,
  upsertResourcePoints: (...args: unknown[]) =>
    mockUpsertResourcePoints(...args) as unknown,
}));

jest.mock("expo-constants", () => ({ expoConfig: { version: "1.2.3" } }));

const BBOX = { west: -79.5, south: 37.9, east: -75.0, north: 39.8 };

/** Over the 32 MiB body cap. */
const OVERSIZED = 33 * 1024 * 1024;

/** A name far longer than any real one. */
const LONG_NAME = "x".repeat(100_000);

/** Make fetch answer 200 with `body`, optionally declaring a length. */
function respond(body: string, declared?: number): void {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-length" && declared !== undefined
          ? String(declared)
          : null,
    },
    text: () => Promise.resolve(body),
  });
}

beforeEach(() => {
  mockDeleteResourcesByType.mockClear();
  mockUpsertResourcePoints.mockClear();
});

describe("fetchShelters", () => {
  it("refuses an oversized response and leaves the cache alone", async () => {
    respond('{"features":[]}', OVERSIZED);
    await expect(fetchShelters(BBOX, "md")).rejects.toThrow(/too large/);
    expect(mockDeleteResourcesByType).not.toHaveBeenCalled();
  });

  it("caps a shelter's name", async () => {
    respond(
      JSON.stringify({
        features: [
          {
            attributes: { shelter_id: 1, shelter_name: LONG_NAME },
            geometry: { x: -76.6, y: 39.4 },
          },
        ],
      }),
    );
    const [shelter] = await fetchShelters(BBOX, "md");
    expect(shelter?.name).toHaveLength(MAX_NAME_CHARS);
    expect(shelter?.name.endsWith("…")).toBe(true);
  });
});

describe("overpassQuery", () => {
  it("refuses an oversized answer as too large, not as a busy server", async () => {
    respond('{"elements":[]}', OVERSIZED);
    await expect(overpassQuery("q")).rejects.toThrow(/too large/);
  });
});

describe("fetchWaterSources", () => {
  it("drops an oversized USGS answer instead of parsing it", async () => {
    respond(
      [
        "site_no\tstation_nm\tdec_lat_va\tdec_long_va",
        "15s\t50s\t16s\t16s",
        "01589000\tPatapsco\t39.31\t-76.79",
      ].join("\n"),
      OVERSIZED,
    );
    await expect(fetchWaterSources("MD", BBOX, "md")).resolves.toEqual([]);
    expect(mockUpsertResourcePoints).not.toHaveBeenCalled();
  });

  it("caps a USGS site's name", async () => {
    const rdb = [
      "agency_cd\tsite_no\tstation_nm\tsite_tp_cd\tdec_lat_va\tdec_long_va",
      "5s\t15s\t50s\t7s\t16s\t16s",
      `USGS\t01589000\t${LONG_NAME}\tST\t39.31\t-76.79`,
    ].join("\n");
    global.fetch = jest.fn((url: string) =>
      Promise.resolve(
        url.includes("waterservices.usgs.gov")
          ? {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: () => Promise.resolve(rdb),
            }
          : { ok: false, status: 503 },
      ),
    ) as unknown as typeof fetch;

    const [site] = await fetchWaterSources("MD", BBOX, "md");
    expect(site?.id).toBe("usgs-01589000");
    expect(site?.name).toHaveLength(MAX_NAME_CHARS);
  });
});

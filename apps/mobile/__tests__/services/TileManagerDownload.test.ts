/**
 * downloadRegion() writes a real tile file or fails — never a corrupt one, and
 * never at the cost of the copy already on the device.
 *
 * Defects this pins:
 * - The HTTP status was never checked, so a 404 body was kept as the region's
 *   .pmtiles file and the region marked downloaded.
 * - "Resume" sent `Range: bytes=N-` for the bytes on disk, but the download
 *   overwrites rather than appends, leaving only the file's tail.
 * - An update deleted the existing file before downloading, so a failed update
 *   left the region with no map at all (#179). Downloads now land in a `.part`
 *   file that replaces the old one only on success.
 *
 * And for the packaged fuel stations (#200): a file is loaded only once it
 * matches the manifest's SHA-256, and a fuel problem never costs the map.
 *
 * And for the map and routing archives (#292): each must be the size and MD5
 * the manifest gives before it replaces anything, and a package whose routing
 * archive fails is recorded as incomplete, not as current with a path to a
 * file that does not exist.
 *
 * And for the destination search index (#208): it is checked by size and MD5
 * like the archives, its open handle is closed before the file is replaced,
 * and an index problem never costs the map.
 */
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";

import { insertDownloadedRegion } from "@/db/queries/regions";
import { downloadRegion } from "@/services/tiles/TileManager";
import { INCOMPLETE_VERSION } from "@/services/tiles/TileVersions";

import type { Region } from "@bugrout/shared";

const mockCreateDownloadResumable = jest.fn();
const mockDeleteAsync = jest.fn(
  (_path: string, _options?: { idempotent?: boolean }) => Promise.resolve(),
);
const mockMoveAsync = jest.fn((_options: { from: string; to: string }) =>
  Promise.resolve(),
);

/** Size each downloaded `.part` file reports, by path; absent means unknown. */
const mockPartSizes = new Map<string, number>();
/** MD5 each downloaded `.part` file reports when asked, by path. */
const mockPartMd5s = new Map<string, string>();
const mockGetInfoAsync = jest.fn((path: string, options?: { md5?: boolean }) =>
  Promise.resolve({
    exists: true,
    size: mockPartSizes.get(path),
    ...(options?.md5 ? { md5: mockPartMd5s.get(path) } : {}),
  }),
);

const mockReadAsStringAsync = jest.fn((_path: string) => Promise.resolve(""));
const mockLoadPackagedFuelStations = jest.fn(
  (_text: string, _regionId: string, _builtAt: number) => Promise.resolve(3),
);

jest.mock("@/platform/fileSystem", () => ({
  documentDirectory: "file:///docs/",
  readAsStringAsync: (path: string) => mockReadAsStringAsync(path),
  getInfoAsync: (path: string, options?: { md5?: boolean }) =>
    mockGetInfoAsync(path, options),
  makeDirectoryAsync: jest.fn(() => Promise.resolve()),
  deleteAsync: (path: string, options?: { idempotent?: boolean }) =>
    mockDeleteAsync(path, options),
  moveAsync: (options: { from: string; to: string }) => mockMoveAsync(options),
  createDownloadResumable: (...args: unknown[]) =>
    mockCreateDownloadResumable(...args) as unknown,
}));
jest.mock("@/db/queries/downloads", () => ({
  upsertDownloadProgress: jest.fn(() => Promise.resolve()),
  deleteDownloadProgress: jest.fn(() => Promise.resolve()),
}));
jest.mock("@/db/queries/regions", () => ({
  insertDownloadedRegion: jest.fn(() => Promise.resolve()),
  deleteDownloadedRegion: jest.fn(() => Promise.resolve()),
  getDownloadedRegions: jest.fn(() => Promise.resolve([])),
}));
jest.mock("@/db/queries/resources", () => ({
  deleteResourcesByRegion: jest.fn(() => Promise.resolve()),
}));
jest.mock("@/services/resources/FuelService", () => ({
  loadPackagedFuelStations: (text: string, regionId: string, builtAt: number) =>
    mockLoadPackagedFuelStations(text, regionId, builtAt),
}));
jest.mock("@/platform/crypto", () => ({
  sha256Hex: (text: string) =>
    Promise.resolve(
      jest
        .requireActual<{ createHash: typeof createHash }>("crypto")
        .createHash("sha256")
        .update(text)
        .digest("hex"),
    ),
}));
const mockCaptureError = jest.fn(
  (_error: Error, _context?: Record<string, unknown>) => undefined,
);
jest.mock("@/services/CrashReporting", () => ({
  captureError: (error: Error, context?: Record<string, unknown>) => {
    mockCaptureError(error, context);
  },
}));
/**
 * Each time a region's index was held closed: the region, and how many moves
 * had been made when it closed and when it reopened.
 */
const mockClosedSpans: { regionId: string; from: number; to: number }[] = [];
jest.mock("@/services/geocoding/OnDeviceSearch", () => ({
  withGeocodeIndexClosed: async (
    regionId: string,
    change: () => Promise<unknown>,
  ) => {
    const from = mockMoveAsync.mock.calls.length;
    try {
      return await change();
    } finally {
      mockClosedSpans.push({
        regionId,
        from,
        to: mockMoveAsync.mock.calls.length,
      });
    }
  },
  geocodeIndexFileName: (regionId: string) => `${regionId}.geocode.sqlite`,
}));
jest.mock("@/platform/analytics", () => ({
  track: jest.fn(),
  Events: { TILE_DOWNLOAD_COMPLETED: "tile_download_completed" },
}));

const MARYLAND: Region = {
  id: "md",
  name: "Maryland",
  bbox: { west: -79.49, south: 37.89, east: -75.05, north: 39.72 },
  pmtilesSize: 145_188_267,
  valhallaSize: 0,
  version: "2026.09.28",
  updatedAt: 0,
};

const PMTILES_PATH = "file:///docs/tiles/md/md.pmtiles";
const PART_PATH = `${PMTILES_PATH}.part`;
const VALHALLA_PATH = "file:///docs/tiles/md/md.valhalla.tar.gz";
const VALHALLA_PART_PATH = `${VALHALLA_PATH}.part`;

/** The downloaded file: resolves with `status`, or rejects with `error`. */
function respondWith(status: number | Error): void {
  mockCreateDownloadResumable.mockReturnValue({
    downloadAsync: () =>
      status instanceof Error
        ? Promise.reject(status)
        : Promise.resolve({ uri: PART_PATH, status }),
  });
}

/** Every URL the download requested, in order. */
const requestedUrls = (): string[] =>
  mockCreateDownloadResumable.mock.calls.map(([url]) => url as string);

/** Every path the download deleted. */
const deletedPaths = (): string[] =>
  mockDeleteAsync.mock.calls.map(([path]) => path);

describe("downloadRegion", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPartSizes.clear();
    mockPartMd5s.clear();
    mockPartSizes.set(PART_PATH, MARYLAND.pmtilesSize);
  });

  it("downloads into a .part file and moves it into place on success", async () => {
    respondWith(200);

    await downloadRegion(MARYLAND);

    const [url, dest, options] = mockCreateDownloadResumable.mock.calls[0] as [
      string,
      string,
      { headers?: Record<string, string> },
    ];
    expect(url).toMatch(/\/v1\/tiles\/md\/pmtiles$/);
    expect(dest).toBe(PART_PATH);
    expect(options.headers?.Range).toBeUndefined();
    expect(mockMoveAsync).toHaveBeenCalledWith({
      from: PART_PATH,
      to: PMTILES_PATH,
    });
    expect(deletedPaths()).not.toContain(PMTILES_PATH);
  });

  it("records the new version, so an update clears the stale state", async () => {
    respondWith(200);

    await downloadRegion(MARYLAND);

    expect(insertDownloadedRegion).toHaveBeenCalledWith(
      expect.objectContaining({ id: "md", version: "2026.09.28" }),
    );
  });

  it("leaves the existing map untouched when the server answers with an error", async () => {
    respondWith(404);

    await expect(downloadRegion(MARYLAND)).rejects.toThrow("HTTP 404");

    expect(deletedPaths()).toContain(PART_PATH);
    expect(deletedPaths()).not.toContain(PMTILES_PATH);
    expect(mockMoveAsync).not.toHaveBeenCalled();
    expect(insertDownloadedRegion).not.toHaveBeenCalled();
  });

  it("leaves the existing map untouched when the download itself fails", async () => {
    respondWith(new Error("The network connection was lost."));

    await expect(downloadRegion(MARYLAND)).rejects.toThrow(
      "network connection was lost",
    );

    expect(deletedPaths()).toContain(PART_PATH);
    expect(deletedPaths()).not.toContain(PMTILES_PATH);
    expect(mockMoveAsync).not.toHaveBeenCalled();
  });

  describe("packaged fuel stations (#200)", () => {
    /** The pipeline's real output, as the tile server would serve it. */
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- this test's own fixture, at a path built from __dirname
    const FUEL = readFileSync(
      join(__dirname, "../fixtures/fuel-package.json"),
      "utf8",
    );
    const WITH_FUEL: Region = {
      ...MARYLAND,
      updatedAt: 1_790_731_024_103,
      fuelSize: Buffer.byteLength(FUEL),
      fuelSha256: createHash("sha256").update(FUEL).digest("hex"),
    };
    const FUEL_PATH = "file:///docs/tiles/md/md.fuel.json";

    beforeEach(() => {
      mockReadAsStringAsync.mockResolvedValue(FUEL);
    });

    it("downloads, verifies and loads them with the map", async () => {
      respondWith(200);

      await downloadRegion(WITH_FUEL);

      expect(requestedUrls().at(-1)).toMatch(/\/v1\/tiles\/md\/fuel$/);
      expect(mockReadAsStringAsync).toHaveBeenCalledWith(FUEL_PATH);
      expect(mockLoadPackagedFuelStations).toHaveBeenCalledWith(
        FUEL,
        "md",
        WITH_FUEL.updatedAt,
      );
      expect(mockCaptureError).not.toHaveBeenCalled();
      expect(insertDownloadedRegion).toHaveBeenCalledWith(
        expect.objectContaining({
          sizeBytes: MARYLAND.pmtilesSize + Buffer.byteLength(FUEL),
        }),
      );
    });

    it("discards a file that doesn't match the manifest, keeping the map", async () => {
      respondWith(200);
      mockReadAsStringAsync.mockResolvedValue(FUEL.replace("Shell", "Shelk"));

      await downloadRegion(WITH_FUEL);

      expect(mockLoadPackagedFuelStations).not.toHaveBeenCalled();
      expect(deletedPaths()).toContain(FUEL_PATH);
      expect(insertDownloadedRegion).toHaveBeenCalled();
      // A bad package must be seen, not just survived.
      expect(mockCaptureError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("verification") as unknown,
        }),
        { regionId: "md", stage: "packaged-fuel" },
      );
    });

    it("keeps the map when the fuel download fails", async () => {
      mockCreateDownloadResumable.mockImplementation((url: string) => ({
        downloadAsync: () =>
          Promise.resolve({
            uri: "",
            status: url.endsWith("/fuel") ? 404 : 200,
          }),
      }));

      await downloadRegion(WITH_FUEL);

      expect(mockLoadPackagedFuelStations).not.toHaveBeenCalled();
      expect(insertDownloadedRegion).toHaveBeenCalled();
    });

    it("asks for none from a package built before fuel was packaged", async () => {
      respondWith(200);

      await downloadRegion(MARYLAND);

      expect(requestedUrls().some((u) => u.endsWith("/fuel"))).toBe(false);
      expect(mockLoadPackagedFuelStations).not.toHaveBeenCalled();
    });
  });

  describe("map and routing archive sizes and MD5s (#292)", () => {
    const WITH_ROUTING: Region = { ...MARYLAND, valhallaSize: 52_000_000 };

    it("discards a map file that isn't the manifest's size, keeping the old one", async () => {
      respondWith(200);
      mockPartSizes.set(PART_PATH, MARYLAND.pmtilesSize - 1);

      await expect(downloadRegion(MARYLAND)).rejects.toThrow(
        `expected ${String(MARYLAND.pmtilesSize)}`,
      );

      expect(deletedPaths()).toContain(PART_PATH);
      expect(deletedPaths()).not.toContain(PMTILES_PATH);
      expect(mockMoveAsync).not.toHaveBeenCalled();
      expect(insertDownloadedRegion).not.toHaveBeenCalled();
    });

    it("fails closed when the downloaded file's size can't be read", async () => {
      respondWith(200);
      mockPartSizes.delete(PART_PATH);

      await expect(downloadRegion(MARYLAND)).rejects.toThrow("of unknown size");

      expect(mockMoveAsync).not.toHaveBeenCalled();
      expect(insertDownloadedRegion).not.toHaveBeenCalled();
    });

    it("records the routing archive when it downloads at the right size", async () => {
      respondWith(200);
      mockPartSizes.set(VALHALLA_PART_PATH, WITH_ROUTING.valhallaSize);

      await downloadRegion(WITH_ROUTING);

      expect(mockMoveAsync).toHaveBeenCalledWith({
        from: VALHALLA_PART_PATH,
        to: VALHALLA_PATH,
      });
      expect(insertDownloadedRegion).toHaveBeenCalledWith(
        expect.objectContaining({
          valhallaTilesPath: VALHALLA_PATH,
          version: "2026.09.28",
        }),
      );
      expect(mockCaptureError).not.toHaveBeenCalled();
    });

    it.each([
      ["fails to download", 404, WITH_ROUTING.valhallaSize],
      ["is the wrong size", 200, WITH_ROUTING.valhallaSize - 4096],
    ])(
      "records the map as incomplete when the routing archive %s",
      async (_case, status, size) => {
        mockCreateDownloadResumable.mockImplementation((url: string) => ({
          downloadAsync: () =>
            Promise.resolve({
              uri: "",
              status: url.endsWith("/valhalla") ? status : 200,
            }),
        }));
        mockPartSizes.set(VALHALLA_PART_PATH, size);

        await downloadRegion(WITH_ROUTING);

        expect(mockMoveAsync).not.toHaveBeenCalledWith(
          expect.objectContaining({ to: VALHALLA_PATH }),
        );
        // The map is kept, but the region is not passed off as current with
        // a routing path to a file that isn't there.
        expect(insertDownloadedRegion).toHaveBeenCalledWith(
          expect.objectContaining({
            pmtilesPath: PMTILES_PATH,
            valhallaTilesPath: "",
            version: INCOMPLETE_VERSION,
          }),
        );
        expect(mockCaptureError).toHaveBeenCalledWith(expect.any(Error), {
          regionId: "md",
          stage: "routing-tiles",
        });
      },
    );

    describe("with MD5s in the manifest", () => {
      const PM_MD5 = "0123456789abcdef0123456789abcdef";
      const VH_MD5 = "fedcba9876543210fedcba9876543210";
      const WITH_DIGESTS: Region = {
        ...WITH_ROUTING,
        pmtilesMd5: PM_MD5,
        valhallaMd5: VH_MD5,
      };

      beforeEach(() => {
        respondWith(200);
        mockPartSizes.set(VALHALLA_PART_PATH, WITH_ROUTING.valhallaSize);
        mockPartMd5s.set(PART_PATH, PM_MD5);
        mockPartMd5s.set(VALHALLA_PART_PATH, VH_MD5);
      });

      it("moves both archives into place when they match, hashing natively", async () => {
        // Hex case differs between tools; it must not matter.
        await downloadRegion({
          ...WITH_DIGESTS,
          pmtilesMd5: PM_MD5.toUpperCase(),
        });

        expect(mockGetInfoAsync).toHaveBeenCalledWith(PART_PATH, { md5: true });
        expect(mockMoveAsync).toHaveBeenCalledWith({
          from: PART_PATH,
          to: PMTILES_PATH,
        });
        expect(insertDownloadedRegion).toHaveBeenCalledWith(
          expect.objectContaining({
            valhallaTilesPath: VALHALLA_PATH,
            version: "2026.09.28",
          }),
        );
      });

      it("discards a right-sized map file whose MD5 doesn't match, keeping the old one", async () => {
        mockPartMd5s.set(PART_PATH, "ffffffffffffffffffffffffffffffff");

        await expect(downloadRegion(WITH_DIGESTS)).rejects.toThrow(
          `expected ${PM_MD5}`,
        );

        expect(deletedPaths()).toContain(PART_PATH);
        expect(deletedPaths()).not.toContain(PMTILES_PATH);
        expect(mockMoveAsync).not.toHaveBeenCalled();
        expect(insertDownloadedRegion).not.toHaveBeenCalled();
      });

      it("fails closed when the downloaded file's MD5 can't be read", async () => {
        mockPartMd5s.delete(PART_PATH);

        await expect(downloadRegion(WITH_DIGESTS)).rejects.toThrow(
          "has MD5 unknown",
        );

        expect(mockMoveAsync).not.toHaveBeenCalled();
        expect(insertDownloadedRegion).not.toHaveBeenCalled();
      });

      it("records the map as incomplete when the routing archive's MD5 doesn't match", async () => {
        mockPartMd5s.set(
          VALHALLA_PART_PATH,
          "ffffffffffffffffffffffffffffffff",
        );

        await downloadRegion(WITH_DIGESTS);

        expect(deletedPaths()).toContain(VALHALLA_PART_PATH);
        expect(mockMoveAsync).not.toHaveBeenCalledWith(
          expect.objectContaining({ to: VALHALLA_PATH }),
        );
        expect(insertDownloadedRegion).toHaveBeenCalledWith(
          expect.objectContaining({
            pmtilesPath: PMTILES_PATH,
            valhallaTilesPath: "",
            version: INCOMPLETE_VERSION,
          }),
        );
        expect(mockCaptureError).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining(`expected ${VH_MD5}`) as unknown,
          }),
          { regionId: "md", stage: "routing-tiles" },
        );
      });
    });

    // The live manifest today: sizes, no routing archive, and no MD5 until
    // the package is rebuilt. The map is checked by size alone, nothing is
    // hashed, and the region is recorded as current.
    it("verifies a package without MD5s by size alone, without hashing", async () => {
      respondWith(200);

      await downloadRegion(MARYLAND);

      expect(mockGetInfoAsync).toHaveBeenCalledWith(PART_PATH, undefined);
      expect(mockGetInfoAsync).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ md5: true }),
      );
      expect(mockMoveAsync).toHaveBeenCalledWith({
        from: PART_PATH,
        to: PMTILES_PATH,
      });
      expect(insertDownloadedRegion).toHaveBeenCalledWith(
        expect.objectContaining({ version: "2026.09.28" }),
      );
    });

    it("records no routing path for a package that has none", async () => {
      respondWith(200);

      await downloadRegion(MARYLAND);

      expect(insertDownloadedRegion).toHaveBeenCalledWith(
        expect.objectContaining({
          valhallaTilesPath: "",
          version: "2026.09.28",
        }),
      );
    });
  });

  describe("destination search index (#208)", () => {
    const INDEX_PATH = "file:///docs/tiles/md/md.geocode.sqlite";
    const INDEX_PART_PATH = `${INDEX_PATH}.part`;
    const WITH_INDEX: Region = {
      ...MARYLAND,
      geocodeSize: 134_000_000,
      geocodeSha256: "ab".repeat(32),
      geocodeMd5: "0123456789abcdef0123456789abcdef",
    };

    beforeEach(() => {
      mockClosedSpans.length = 0;
      respondWith(200);
      mockPartSizes.set(INDEX_PART_PATH, WITH_INDEX.geocodeSize ?? 0);
      mockPartMd5s.set(INDEX_PART_PATH, WITH_INDEX.geocodeMd5 ?? "");
    });

    it("downloads it with the map, checked by size and MD5", async () => {
      await downloadRegion(WITH_INDEX);

      expect(requestedUrls()).toContainEqual(
        expect.stringMatching(/\/v1\/tiles\/md\/geocode$/),
      );
      expect(mockGetInfoAsync).toHaveBeenCalledWith(INDEX_PART_PATH, {
        md5: true,
      });
      expect(mockMoveAsync).toHaveBeenCalledWith({
        from: INDEX_PART_PATH,
        to: INDEX_PATH,
      });
    });

    it("keeps the index closed until its file has been replaced", async () => {
      await downloadRegion(WITH_INDEX);

      const swap = mockMoveAsync.mock.calls.findIndex(
        ([options]) => options.to === INDEX_PATH,
      );
      expect(swap).toBeGreaterThanOrEqual(0);
      // The swap is the move made while the index was held closed.
      expect(mockClosedSpans).toEqual([
        { regionId: "md", from: swap, to: swap + 1 },
      ]);
    });

    it("discards an index whose MD5 doesn't match, keeping the map", async () => {
      mockPartMd5s.set(INDEX_PART_PATH, "f".repeat(32));

      await downloadRegion(WITH_INDEX);

      expect(deletedPaths()).toContain(INDEX_PART_PATH);
      expect(mockMoveAsync).not.toHaveBeenCalledWith(
        expect.objectContaining({ to: INDEX_PATH }),
      );
      expect(insertDownloadedRegion).toHaveBeenCalled();
      expect(mockCaptureError).toHaveBeenCalledWith(expect.any(Error), {
        regionId: "md",
        stage: "search-index",
      });
    });

    it("asks for none from a package built before the index was packaged", async () => {
      await downloadRegion(MARYLAND);

      expect(requestedUrls().some((u) => u.endsWith("/geocode"))).toBe(false);
    });
  });
});

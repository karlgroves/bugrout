/**
 * Destination search against a downloaded region's own index (#208).
 *
 * The search runs its real SQL against SQLite (Node's built-in `node:sqlite`)
 * over the schema `data-pipeline/osm/extract-geocode.sh` writes, so a query
 * that the index's FTS5 table would reject, or that ranks or joins wrongly,
 * fails here rather than on a device.
 */

import { DatabaseSync } from "node:sqlite";

import { getDownloadedRegions } from "@/db/queries/regions";
import { openDatabaseInDirectoryAsync } from "@/platform/sqlite";
import {
  closeGeocodeIndex,
  searchOnDevice,
  toMatchQuery,
  withGeocodeIndexClosed,
} from "@/services/geocoding/OnDeviceSearch";

import type { SQLiteDatabase } from "@/platform/sqlite";
import type { DownloadedRegion } from "@bugrout/shared";

type SqlParam = string | number | null;

/** The schema extract-geocode.sh writes, version 1. */
const INDEX_SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE places (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT, housenumber TEXT,
    street TEXT, city TEXT, postcode TEXT, lat REAL NOT NULL, lon REAL NOT NULL
  );
  CREATE VIRTUAL TABLE places_fts USING fts5(
    name, housenumber, street, city, postcode,
    content = 'places', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2'
  );`;

type Place = [
  kind: string,
  name: string | null,
  housenumber: string | null,
  street: string | null,
  city: string | null,
  postcode: string | null,
  lat: number,
  lon: number,
];

/** An index holding `places`, behind the app's database interface. */
function buildIndex(places: Place[]): SQLiteDatabase {
  const raw = new DatabaseSync(":memory:");
  raw.exec(INDEX_SCHEMA);
  const insert = raw.prepare(
    "INSERT INTO places (kind, name, housenumber, street, city, postcode, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const place of places) insert.run(...place);
  raw.exec("INSERT INTO places_fts (places_fts) VALUES ('rebuild')");
  return {
    execAsync: () => Promise.resolve(),
    runAsync: () => Promise.resolve({ changes: 0 }),
    getAllAsync: <T>(sql: string, ...params: unknown[]) =>
      Promise.resolve(raw.prepare(sql).all(...(params as SqlParam[])) as T[]),
    getFirstAsync: () => Promise.resolve(null),
    closeAsync: jest.fn(() => {
      raw.close();
      return Promise.resolve();
    }),
  };
}

const MARYLAND: Place[] = [
  ["address", null, "120", "Main Street", "Annapolis", "21401", 38.97, -76.49],
  [
    "address",
    null,
    "121",
    "Main Street",
    "Annapolis",
    "21401",
    38.971,
    -76.491,
  ],
  [
    "poi",
    "Annapolis High School",
    "2700",
    "Riva Road",
    "Annapolis",
    null,
    38.96,
    -76.53,
  ],
  ["place", "Frederick", null, null, null, null, 39.41, -77.41],
];

/** Region files that exist on the "device", by full path. */
const mockExisting = new Set<string>();
const mockIndexes = new Map<string, SQLiteDatabase>();

jest.mock("@/db/queries/regions", () => ({
  getDownloadedRegions: jest.fn(),
}));
jest.mock("@/platform/fileSystem", () => ({
  getInfoAsync: (path: string) =>
    Promise.resolve({ exists: mockExisting.has(path) }),
}));
jest.mock("@/platform/sqlite", () => ({
  openDatabaseInDirectoryAsync: jest.fn((name: string, dir: string) =>
    Promise.resolve(mockIndexes.get(`${dir}${name}`) ?? null),
  ),
}));
jest.mock("@/services/CrashReporting", () => ({ captureError: jest.fn() }));

const mockRegions = getDownloadedRegions as jest.MockedFunction<
  typeof getDownloadedRegions
>;
const mockOpen = openDatabaseInDirectoryAsync as jest.MockedFunction<
  typeof openDatabaseInDirectoryAsync
>;

/** A downloaded region whose files live in file:///docs/tiles/<id>/. */
function region(id: string, name: string): DownloadedRegion {
  return {
    id,
    name,
    bbox: { west: -80, south: 37, east: -75, north: 40 },
    pmtilesPath: `file:///docs/tiles/${id}/${id}.pmtiles`,
    valhallaTilesPath: "",
    downloadedAt: 0,
    sizeBytes: 0,
    version: "2026.12.01",
  };
}

/** Put a region's index on the "device". */
function install(id: string, places: Place[]): SQLiteDatabase {
  const path = `file:///docs/tiles/${id}/${id}.geocode.sqlite`;
  const db = buildIndex(places);
  mockExisting.add(path);
  mockIndexes.set(path, db);
  return db;
}

beforeEach(async () => {
  for (const id of ["md", "va"]) await closeGeocodeIndex(id);
  mockExisting.clear();
  mockIndexes.clear();
  jest.clearAllMocks();
});

describe("toMatchQuery", () => {
  it("matches every word as a prefix", () => {
    expect(toMatchQuery("120 Main St")).toBe('"120"* "main"* "st"*');
  });

  it("drops FTS5 syntax, so nothing typed is read as an operator", () => {
    expect(toMatchQuery('main" OR name:* NEAR(')).toBe(
      '"main"* "or"* "name"* "near"*',
    );
  });

  it("has nothing to match for punctuation alone", () => {
    expect(toMatchQuery(" ,.- ")).toBeNull();
  });
});

describe("searchOnDevice", () => {
  it("finds an address by number and abbreviated street", async () => {
    install("md", MARYLAND);
    mockRegions.mockResolvedValue([region("md", "Maryland")]);

    const results = await searchOnDevice("120 main st");

    expect(results).toEqual([
      {
        source: "device",
        displayName: "120 Main Street, Annapolis, Maryland, 21401",
        shortName: "120 Main Street, Annapolis",
        lat: 38.97,
        lng: -76.49,
      },
    ]);
  });

  it("labels a named place by its name first", async () => {
    install("md", MARYLAND);
    mockRegions.mockResolvedValue([region("md", "Maryland")]);

    const [school] = await searchOnDevice("annapolis high");
    expect(school?.shortName).toBe(
      "Annapolis High School, 2700 Riva Road, Annapolis",
    );

    const [town] = await searchOnDevice("frederick");
    expect(town).toMatchObject({ shortName: "Frederick", lat: 39.41 });
  });

  it("searches every downloaded region and merges the matches", async () => {
    install("md", MARYLAND);
    install("va", [
      ["place", "Fredericksburg", null, null, null, null, 38.3, -77.46],
    ]);
    mockRegions.mockResolvedValue([
      region("md", "Maryland"),
      region("va", "Virginia"),
    ]);

    const names = (await searchOnDevice("frederick")).map((r) => r.shortName);
    expect(names.sort()).toEqual(["Frederick", "Fredericksburg"]);
  });

  it("never opens a path that has no index, so SQLite cannot create one", async () => {
    mockRegions.mockResolvedValue([region("md", "Maryland")]);

    await expect(searchOnDevice("main")).resolves.toEqual([]);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it("skips a region whose index fails, and still answers from the rest", async () => {
    install("va", [
      ["place", "Fredericksburg", null, null, null, null, 38.3, -77.46],
    ]);
    const broken = install("md", MARYLAND);
    broken.getAllAsync = () => Promise.reject(new Error("malformed"));
    mockRegions.mockResolvedValue([
      region("md", "Maryland"),
      region("va", "Virginia"),
    ]);

    const results = await searchOnDevice("fredericksburg");
    expect(results.map((r) => r.shortName)).toEqual(["Fredericksburg"]);
  });

  it("opens an index once, and closes it before its file is replaced", async () => {
    const db = install("md", MARYLAND);
    mockRegions.mockResolvedValue([region("md", "Maryland")]);

    await searchOnDevice("main");
    await searchOnDevice("riva");
    expect(mockOpen).toHaveBeenCalledTimes(1);

    await closeGeocodeIndex("md");
    expect(db.closeAsync).toHaveBeenCalledTimes(1);
  });

  it("caches no handle on a file that is being replaced", async () => {
    const old = install("md", MARYLAND);
    mockRegions.mockResolvedValue([region("md", "Maryland")]);
    await searchOnDevice("main");

    // A search while the new file downloads must not reopen the old one.
    const during = await withGeocodeIndexClosed("md", async () => {
      const found = await searchOnDevice("main");
      install("md", MARYLAND.slice(0, 1)); // the swap
      return found;
    });

    expect(during).toEqual([]);
    expect(old.closeAsync).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    // After the swap, the next search opens the new file.
    await expect(searchOnDevice("main")).resolves.toHaveLength(1);
    expect(mockOpen).toHaveBeenCalledTimes(2);
  });
});

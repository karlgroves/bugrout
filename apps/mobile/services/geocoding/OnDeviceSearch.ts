/**
 * Destination search against the downloaded regions' own search indexes
 * (#208).
 *
 * Each region package can carry `<id>.geocode.sqlite`, an FTS5 index of the
 * region's addresses, settlements and named places, built by
 * `data-pipeline/osm/extract-geocode.sh`. Searching it needs no network, and
 * nothing typed leaves the device. `Geocoder.searchDestinations` asks here
 * first and goes to Nominatim only when no downloaded region has a match;
 * otherwise the picker offers an online search the user has to ask for.
 *
 * The index file's schema is the pipeline's, version 1:
 * `places(id, kind, name, housenumber, street, city, postcode, lat, lon)` with
 * `places_fts` over name, housenumber, street, city and postcode.
 */

import { getDownloadedRegions } from "@/db/queries/regions";
import * as FileSystem from "@/platform/fileSystem";
import {
  openDatabaseInDirectoryAsync,
  type SQLiteDatabase,
} from "@/platform/sqlite";
import { captureError } from "@/services/CrashReporting";

import type { GeocodeResult } from "./Geocoder";
import type { DownloadedRegion } from "@bugrout/shared";

/** Most results returned, the same cap as the online search. */
const MAX_RESULTS = 8;

/** Most words of a query used; the rest add little and cost a slower match. */
const MAX_TOKENS = 8;

/** A row of the index's `places` table, with its match score. */
interface PlaceRow {
  kind: string;
  name: string | null;
  housenumber: string | null;
  street: string | null;
  city: string | null;
  postcode: string | null;
  lat: number;
  lon: number;
  /** FTS5 bm25: lower is a better match. */
  score: number;
}

const SEARCH_SQL = `SELECT p.kind, p.name, p.housenumber, p.street, p.city,
  p.postcode, p.lat, p.lon, bm25(places_fts) AS score
  FROM places_fts JOIN places p ON p.id = places_fts.rowid
  WHERE places_fts MATCH ? ORDER BY score LIMIT ${String(MAX_RESULTS)}`;

/** Open index handles by region id; `null` when the region has no index. */
const openIndexes = new Map<string, Promise<SQLiteDatabase | null>>();

/**
 * How many changes to each region's index file are in progress. A region
 * listed here is never opened, so no handle can be cached on a file that is
 * about to be replaced or deleted.
 */
const changing = new Map<string, number>();

/**
 * The file name of a region's search index inside its tiles directory.
 *
 * @param regionId - The region id, e.g. `md`.
 * @returns `md.geocode.sqlite`.
 */
export function geocodeIndexFileName(regionId: string): string {
  return `${regionId}.geocode.sqlite`;
}

/**
 * Turn typed text into an FTS5 query that every word must match, each as a
 * prefix, so "120 main st" finds "120 Main Street".
 *
 * Only letters and digits survive, each word quoted, so nothing the user types
 * can be read as FTS5 syntax (`AND`, `NEAR`, `*`, column filters, quotes).
 *
 * @param query - The user's search text.
 * @returns The MATCH expression, or `null` when there are no words in it.
 */
export function toMatchQuery(query: string): string | null {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!words) return null;
  return words
    .slice(0, MAX_TOKENS)
    .map((word) => `"${word}"*`)
    .join(" ");
}

/**
 * The street line of a row: `"120 Main Street"`, `"Main Street"` or none.
 *
 * @param row - The index row.
 * @returns The street line, or undefined.
 */
function streetLine(row: PlaceRow): string | undefined {
  if (!row.street) return undefined;
  return row.housenumber ? `${row.housenumber} ${row.street}` : row.street;
}

/**
 * Reduce an index row to what the picker renders.
 *
 * @param row - The index row.
 * @param regionName - The downloaded region's name, e.g. `Maryland`.
 * @returns The result, labelled like the online search's.
 */
function toGeocodeResult(row: PlaceRow, regionName: string): GeocodeResult {
  const parts = [row.name, streetLine(row), row.city].filter(
    (part): part is string => Boolean(part),
  );
  const shortName = parts.length > 0 ? parts.join(", ") : regionName;
  const tail = [regionName, row.postcode].filter((part): part is string =>
    Boolean(part),
  );
  return {
    source: "device",
    displayName: [...parts, ...tail].join(", "),
    shortName,
    lat: row.lat,
    lng: row.lon,
  };
}

/**
 * The directory a region's files live in, taken from its map file's path.
 *
 * @param region - The downloaded region.
 * @returns The directory, with a trailing slash.
 */
function regionDirectory(region: DownloadedRegion): string {
  return region.pmtilesPath.slice(0, region.pmtilesPath.lastIndexOf("/") + 1);
}

/**
 * Open a region's search index, once, if it has one.
 *
 * The file's existence is checked first because SQLite *creates* a database
 * at a path that has none, which would leave an empty file behind.
 *
 * @param region - The downloaded region.
 * @returns The open index, or `null` when the region has none.
 */
function openIndex(region: DownloadedRegion): Promise<SQLiteDatabase | null> {
  if (changing.has(region.id)) return Promise.resolve(null);
  const cached = openIndexes.get(region.id);
  if (cached) return cached;
  const opening = (async () => {
    const directory = regionDirectory(region);
    const name = geocodeIndexFileName(region.id);
    const info = await FileSystem.getInfoAsync(`${directory}${name}`);
    if (!info.exists) return null;
    return openDatabaseInDirectoryAsync(name, directory);
  })();
  openIndexes.set(region.id, opening);
  // A failed open is not cached, so the next search tries again.
  opening.catch(() => openIndexes.delete(region.id));
  return opening;
}

/**
 * Close a region's search index, before its file is replaced or deleted.
 *
 * @param regionId - The region id.
 */
export async function closeGeocodeIndex(regionId: string): Promise<void> {
  const opening = openIndexes.get(regionId);
  if (!opening) return;
  openIndexes.delete(regionId);
  const db = await opening.catch(() => null);
  await db?.closeAsync().catch(() => undefined);
}

/**
 * Replace or delete a region's index file with the index closed throughout.
 *
 * Closing it only beforehand is not enough: replacing the file means a
 * download of minutes, and a search in that time would reopen the old file
 * and cache a handle that outlives the swap. While `change` runs, searches
 * skip the region (and go online, as for a region with no index).
 *
 * @param regionId - The region id.
 * @param change - Replaces or deletes the file.
 * @returns What `change` returns.
 */
export async function withGeocodeIndexClosed<T>(
  regionId: string,
  change: () => Promise<T>,
): Promise<T> {
  changing.set(regionId, (changing.get(regionId) ?? 0) + 1);
  try {
    await closeGeocodeIndex(regionId);
    return await change();
  } finally {
    const left = (changing.get(regionId) ?? 1) - 1;
    if (left > 0) changing.set(regionId, left);
    else changing.delete(regionId);
  }
}

/**
 * Search one region's index.
 *
 * @returns Its matching rows, or none when it has no index or the search
 *   fails (reported, so a bad index is seen).
 */
async function searchRegion(
  region: DownloadedRegion,
  match: string,
): Promise<{ row: PlaceRow; region: DownloadedRegion }[]> {
  try {
    const db = await openIndex(region);
    if (!db) return [];
    const rows = await db.getAllAsync<PlaceRow>(SEARCH_SQL, match);
    return rows.map((row) => ({ row, region }));
  } catch (error) {
    captureError(error instanceof Error ? error : new Error(String(error)), {
      regionId: region.id,
      stage: "on-device-search",
    });
    return [];
  }
}

/**
 * Search every downloaded region's index for a typed query.
 *
 * @param query - The user's search text.
 * @returns The best matches across all regions, best first; empty when no
 *   region has an index or none matches.
 */
export async function searchOnDevice(query: string): Promise<GeocodeResult[]> {
  const match = toMatchQuery(query);
  if (!match) return [];
  const regions = await getDownloadedRegions();
  const found = await Promise.all(
    regions.map((region) => searchRegion(region, match)),
  );
  // bm25 is scaled by each index's own document statistics, so ordering rows
  // from two regions' indexes by score is approximate.
  return found
    .flat()
    .sort((a, b) => a.row.score - b.row.score)
    .slice(0, MAX_RESULTS)
    .map(({ row, region }) => toGeocodeResult(row, region.name));
}

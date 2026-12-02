/**
 * FEMA NFHL (National Flood Hazard Layer) Service
 *
 * Flood zones are static data pre-processed into regional tile packages.
 * This service loads them from local storage — no API calls at runtime.
 *
 * The data pipeline bakes FEMA NFHL data into a GeoJSON file per region:
 *   {regionDir}/{regionId}.flood.geojson
 */

import { getDownloadedRegion } from "@/db/queries/regions";
import * as FileSystem from "@/platform/fileSystem";
import { withUsableGeometry } from "@/utils/geo";

import type {
  ThreatZone,
  GeoJSONPolygon,
  GeoJSONMultiPolygon,
} from "@bugrout/shared";

/**
 *
 */
interface FloodFeature {
  type: "Feature";
  properties: {
    FLD_ZONE?: string; // e.g. "A", "AE", "V", "VE", "X"
    ZONE_SUBTY?: string;
    STATIC_BFE?: number;
  };
  geometry: GeoJSONPolygon | GeoJSONMultiPolygon;
}

/** High-risk flood zones (A and V zones) */
const HIGH_RISK_ZONES = new Set(["A", "AE", "AH", "AO", "AR", "V", "VE"]);

/** A region package's flood GeoJSON, as the data pipeline writes it. */
interface FloodFeatureCollection {
  type: "FeatureCollection";
  features: FloodFeature[];
  /** Set by build-region.sh when it had no FEMA data to package (#309). */
  "bugrout:placeholder"?: boolean;
}

/**
 * Whether a region's flood GeoJSON holds no real data (#309).
 *
 * The pipeline has never packaged FEMA data: every region ships an empty
 * collection, and from #309 on it is marked `"bugrout:placeholder": true`.
 * Packages published before the marker carry the same empty collection
 * without it, and a statewide NFHL extract is never empty, so an empty
 * collection counts as a placeholder too. Either way the region has no flood
 * data, which is not the same as having no flood risk.
 */
function isPlaceholderFloodData(collection: FloodFeatureCollection): boolean {
  return (
    collection["bugrout:placeholder"] === true ||
    collection.features.length === 0
  );
}

/**
 * Load flood zone polygons from the locally stored regional package.
 * Returns only high-risk flood zones (A and V designations).
 *
 * Resolves to `[]` when the region has no flood data: no package, no flood
 * file (the app does not download one yet), or a placeholder. The map then
 * says flood data is unavailable rather than drawing an empty layer (#309).
 * A file that is there but cannot be read or parsed REJECTS, the way the
 * network feeds do (#288), so the sync keeps any cached zones and marks the
 * source failed instead of treating "couldn't read it" as "no flood zones".
 */
export async function loadFloodZones(regionId: string): Promise<ThreatZone[]> {
  const region = await getDownloadedRegion(regionId);
  if (!region) return [];

  // The flood GeoJSON is stored alongside the tile files
  const regionDir = region.pmtilesPath.replace(/\/[^/]+$/, "");
  const floodPath = `${regionDir}/${regionId}.flood.geojson`;

  const fileInfo = await FileSystem.getInfoAsync(floodPath);
  if (!fileInfo.exists) return [];

  const content = await FileSystem.readAsStringAsync(floodPath);
  const collection = JSON.parse(content) as FloodFeatureCollection;
  if (isPlaceholderFloodData(collection)) return [];
  return parseFloodFeatures(collection.features, regionId);
}

/**
 * Parse FEMA flood zone features into ThreatZone objects.
 * Filters to high-risk zones only (A and V designations).
 */
export function parseFloodFeatures(
  features: FloodFeature[],
  regionId: string,
): ThreatZone[] {
  const threats = features
    .filter((f) => {
      const zone = f.properties.FLD_ZONE ?? "";
      return HIGH_RISK_ZONES.has(zone);
    })
    .map((f, i) => {
      const zone = f.properties.FLD_ZONE ?? "A";
      const isCoastal = zone.startsWith("V");

      return {
        id: `fema-${regionId}-${i}`,
        type: "flood" as const,
        severity: isCoastal ? ("severe" as const) : ("moderate" as const),
        geometry: f.geometry,
        headline: `FEMA Flood Zone ${zone}`,
        description: f.properties.ZONE_SUBTY
          ? `${f.properties.ZONE_SUBTY}${f.properties.STATIC_BFE ? ` — BFE: ${f.properties.STATIC_BFE} ft` : ""}`
          : `High-risk flood zone (${isCoastal ? "coastal" : "riverine"})`,
        source: "fema" as const,
        fetchedAt: Date.now(),
        expiresAt: null, // Static data, never expires
      };
    });
  // A zone that cannot be drawn or avoided is left out (#287).
  return withUsableGeometry(threats);
}

/**
 * Destination geocoding: the downloaded regions' own search indexes first
 * (`OnDeviceSearch.ts`, #208), then Nominatim.
 *
 * This is the only place in BugRout where a user-typed string leaves the
 * device. Since #208 it leaves only when no downloaded region has a match, or
 * when the user asks for an online search after seeing the on-device matches.
 * Nominatim (operated by the OpenStreetMap Foundation) receives the search
 * query and, unavoidably, the requesting IP address. In an evacuation
 * app, where a person is trying to go is plausibly the most sensitive thing the
 * app handles, so the call is centralized here rather than inlined in a screen
 * — one place to gate, one place to audit, one place to disclose.
 *
 * The bundled privacy policy (`constants/legal.ts`, section 4) names this
 * service and what it receives. Policy and code have to be changed together.
 */

import { getPreference } from "@/db/queries/preferences";
import { timeoutSignal } from "@/utils/abort";
import { appUserAgent } from "@/utils/userAgent";

import { searchOnDevice } from "./OnDeviceSearch";

import type { LatLng } from "@bugrout/shared";

/**
 * Base URL of the Nominatim-compatible geocoder.
 *
 * The usage policy requires that an app "can switch the service at our request
 * at any time", so the host is configuration rather than a constant, as every
 * other service URL in this app already is. Note what this does and does not
 * buy: an `EXPO_PUBLIC_` value is baked in at build time, so the endpoint
 * becomes switchable *in a build*, not switchable *without* one, which is what
 * the policy asks for. Closing that gap needs a config the app reads at
 * runtime, which is part of the hosting decision still open on #208.
 */
const GEOCODER_BASE_URL = (
  process.env.EXPO_PUBLIC_GEOCODER_URL ?? "https://nominatim.openstreetmap.org"
).replace(/\/+$/, "");

/** Nominatim search endpoint. US results only, capped at 8. */
const NOMINATIM_SEARCH = `${GEOCODER_BASE_URL}/search`;

/** Nominatim reverse endpoint: coordinates to an address. */
const NOMINATIM_REVERSE = `${GEOCODER_BASE_URL}/reverse`;

/** Abort a geocoding request that has not answered in this many ms. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Minimum gap between two requests from this device.
 *
 * The OSM Foundation's Nominatim usage policy sets "an absolute maximum of 1
 * request per second", and it is explicit that the limit is per application,
 * not per user: "the sum of traffic by all your users should not exceed the
 * limits". So this is a floor on one device's behaviour, not compliance — no
 * client-side limiter can bound the fleet. The aggregate cap is why #208 stays
 * open on a hosting decision.
 */
const MIN_REQUEST_INTERVAL_MS = 1_000;

/**
 * Thrown when a search is overtaken by a newer one while waiting for its turn
 * under {@link MIN_REQUEST_INTERVAL_MS}. Nothing was sent; the newer search
 * will answer instead.
 */
export class SearchSupersededError extends Error {
  constructor() {
    super("A newer search replaced this one before it was sent");
    this.name = "SearchSupersededError";
  }
}

let lastRequestAt = Number.NEGATIVE_INFINITY;
let latestTicket = 0;

/**
 * Wait until a request may be sent under the rate limit. Only the newest
 * waiting search goes; older ones are dropped, so a burst of typing costs one
 * request rather than a queue of them.
 *
 * @throws {SearchSupersededError} When a newer search arrived while waiting.
 */
async function takeRequestSlot(): Promise<void> {
  const ticket = ++latestTicket;
  const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
  if (wait > 0) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  if (ticket !== latestTicket) throw new SearchSupersededError();
  lastRequestAt = Date.now();
}

/** A single geocoding result, already reduced to what the picker renders. */
export interface GeocodeResult {
  /**
   * Where the result came from: a downloaded region's index, which sent
   * nothing, or Nominatim. The picker offers an online search only after
   * on-device results, because a match inside the region can hide the place
   * the user meant outside it (#208).
   */
  source: "device" | "online";
  /** Full display name: Nominatim's, or the index row's with its region. */
  displayName: string;
  /** Shortened "road, city, state" label for the list row. */
  shortName: string;
  /** Result latitude. */
  lat: number;
  /** Result longitude. */
  lng: number;
}

/**
 * Raw Nominatim address sub-object; every field is optional.
 */
interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  state?: string;
  road?: string;
  house_number?: string;
}

/**
 * Raw Nominatim search result.
 */
interface NominatimResult {
  display_name: string;
  lat: string;
  lon: string;
  address?: NominatimAddress;
}

/**
 * Thrown when geocoding is attempted before the first-launch disclaimer has
 * been accepted.
 *
 * The disclaimer is where the user is shown the privacy policy that discloses
 * this request. Sending the query first would mean disclosing a transmission
 * that had already happened.
 */
export class DisclaimerNotAcceptedError extends Error {
  constructor() {
    super("Geocoding attempted before the disclaimer was accepted");
    this.name = "DisclaimerNotAcceptedError";
  }
}

/**
 * Whether the user has accepted the first-launch disclaimer.
 *
 * @returns True when the stored preference records acceptance.
 */
async function hasAcceptedDisclaimer(): Promise<boolean> {
  return (await getPreference("disclaimer_accepted")) === "true";
}

/**
 * Reduce a Nominatim address to a short, human-readable label.
 *
 * @param address - The address sub-object, when present.
 * @param fallback - The full display name to fall back to.
 * @returns A short label such as `"120 Main St, Oakland, CA"`.
 */
export function buildShortName(
  address: NominatimAddress | undefined,
  fallback: string,
): string {
  const firstSegment = fallback.split(",")[0] ?? fallback;
  if (!address) return firstSegment;

  const parts = [
    streetOf(address),
    address.city ?? address.town ?? address.village,
    address.state,
  ].filter((part): part is string => Boolean(part));

  return parts.length > 0 ? parts.join(", ") : firstSegment;
}

/**
 * The street portion of a Nominatim address, if it has one.
 *
 * @param address - The address sub-object.
 * @returns `"120 Main St"`, `"Main St"`, or undefined.
 */
function streetOf(address: NominatimAddress): string | undefined {
  if (address.house_number && address.road) {
    return `${address.house_number} ${address.road}`;
  }
  return address.road;
}

/**
 * Search the downloaded regions' indexes, or failing that Nominatim, for
 * destinations matching a typed query.
 *
 * When any downloaded region matches, those results are returned and nothing
 * is sent, so a search inside a downloaded region works offline and stays on
 * the device. Nominatim is asked only when no region matches (a place outside
 * every downloaded region, or a region whose package predates the index).
 *
 * A match inside the region does not mean the user meant it: with Maryland
 * downloaded, "washington" finds Washington Boulevard, not the city. So the
 * picker shows on-device results with a "Search online" action, which calls
 * {@link searchOnline} only when the user taps it (#208).
 *
 * Refuses to transmit anything until the disclaimer has been accepted. The
 * screen redirect in `app/_layout.tsx` already keeps a first-launch user away
 * from the destination picker; this is the guarantee that does not depend on
 * navigation state being correct, and it is the one a test can pin.
 *
 * @param query - The user's typed search string.
 * @returns Matching destinations, or an empty array when the request fails.
 *   A failing on-device index is skipped, never fatal: the online search
 *   still answers.
 * @throws {DisclaimerNotAcceptedError} When the disclaimer has not been accepted.
 * @throws {SearchSupersededError} When a newer search replaced this one before
 *   it was sent (requests are held to one per second).
 */
export async function searchDestinations(
  query: string,
): Promise<GeocodeResult[]> {
  if (!(await hasAcceptedDisclaimer())) {
    throw new DisclaimerNotAcceptedError();
  }

  const onDevice = await searchOnDevice(query).catch(() => []);
  if (onDevice.length > 0) return onDevice;

  return requestSearch(query);
}

/**
 * Search Nominatim only, skipping the downloaded regions: the picker's
 * "Search online" action, for a place the on-device results do not cover.
 *
 * Gated on the disclaimer and the rate limit exactly as
 * {@link searchDestinations} is.
 *
 * @param query - The user's typed search string.
 * @returns Matching destinations, or an empty array when the request fails.
 * @throws {DisclaimerNotAcceptedError} When the disclaimer has not been accepted.
 * @throws {SearchSupersededError} When a newer search replaced this one before
 *   it was sent.
 */
export async function searchOnline(query: string): Promise<GeocodeResult[]> {
  if (!(await hasAcceptedDisclaimer())) {
    throw new DisclaimerNotAcceptedError();
  }
  return requestSearch(query);
}

/**
 * Send a search to Nominatim, under the rate limit. Callers check the
 * disclaimer first.
 *
 * @param query - The user's typed search string.
 * @returns Matching destinations, or an empty array when the request fails.
 */
async function requestSearch(query: string): Promise<GeocodeResult[]> {
  const params = new URLSearchParams({
    q: query,
    format: "json",
    limit: "8",
    countrycodes: "us",
    addressdetails: "1",
  });

  await takeRequestSlot();

  const resp = await fetch(`${NOMINATIM_SEARCH}?${params.toString()}`, {
    // Nominatim's usage policy requires a UA that identifies the app (#208).
    headers: { "User-Agent": appUserAgent() },
    signal: timeoutSignal(REQUEST_TIMEOUT_MS),
  });
  if (!resp.ok) return [];

  const data = (await resp.json()) as NominatimResult[];
  return data.map((d) => ({
    source: "online",
    displayName: d.display_name,
    shortName: buildShortName(d.address, d.display_name),
    lat: parseFloat(d.lat),
    lng: parseFloat(d.lon),
  }));
}

/**
 * The address at a point, for labelling a plan set by dropping a pin (#187).
 *
 * Sends coordinates rather than typed text, but it is the same third party
 * receiving the same kind of fact — where the user is interested in going — so
 * it goes through the same gate and the same rate limit as a search, and the
 * bundled policy covers it.
 *
 * A pin is allowed to have no address: a field rally point or a trailhead
 * genuinely has none, and the caller shows a readable label instead.
 *
 * @param point - The point to look up.
 * @returns The display name, or `null` when there is none or the lookup fails.
 * @throws {DisclaimerNotAcceptedError} When the disclaimer has not been accepted.
 * @throws {SearchSupersededError} When a newer request replaced this one.
 */
export async function reverseGeocode(point: LatLng): Promise<string | null> {
  if (!(await hasAcceptedDisclaimer())) {
    throw new DisclaimerNotAcceptedError();
  }

  const params = new URLSearchParams({
    lat: String(point.lat),
    lon: String(point.lng),
    format: "json",
    addressdetails: "1",
  });

  await takeRequestSlot();

  const resp = await fetch(`${NOMINATIM_REVERSE}?${params.toString()}`, {
    headers: { "User-Agent": appUserAgent() },
    signal: timeoutSignal(REQUEST_TIMEOUT_MS),
  });
  if (!resp.ok) return null;

  const data = (await resp.json()) as Partial<NominatimResult>;
  return data.display_name ?? null;
}

/**
 * Says when threat data couldn't be updated (#288).
 *
 * A failed NWS or fire-perimeter fetch used to look exactly like "no active
 * threats": the map drew no overlay and the route preview showed no warning,
 * so a route built with no fire avoidance read as a confirmed-clear one. The
 * resource layers already tell a failure from an empty layer
 * (LayerStatusNotice); this does the same for threats, on the map and on the
 * route preview, where the user commits to the road.
 *
 * The route preview also says when the cached data it checked the route
 * against is older than its refresh interval (#340) — the offline case, where
 * nothing failed because nothing was tried.
 *
 * And the map says when the region has no flood data at all (#309): every
 * region package ships a placeholder flood file, and an empty flood layer
 * otherwise reads as "no flood risk here".
 */

import { useEffect, useRef } from "react";
import { StyleSheet, Text } from "react-native";

import { colors, spacing, typography } from "@/constants/theme";
import { staleSources } from "@/services/threats/ThreatFreshness";
import { useThreatStore } from "@/stores/useThreatStore";
import { announcePolitely } from "@/utils/announce";

import type { ThreatSource, ThreatZone } from "@bugrout/shared";

/** How each source is named to the user. */
const SOURCE_NAMES: Record<ThreatSource, string> = {
  nws: "weather alerts",
  usfs: "fire perimeters",
  fema: "flood zones",
};

/** Where the notice is shown, which decides its wording. */
type NoticeContext = "map" | "route";

/**
 * The notice for the sources whose last refresh failed.
 *
 * @returns E.g. "Couldn't update fire perimeters; this route may not avoid
 *   current threats", or null when every source is current.
 */
export function threatStatusMessage(
  failedSources: Partial<Record<ThreatSource, boolean>>,
  context: NoticeContext,
): string | null {
  const failed = new Set(
    Object.entries(failedSources).flatMap(([source, isFailed]) =>
      isFailed ? [source] : [],
    ),
  );
  const names = Object.entries(SOURCE_NAMES).flatMap(([source, name]) =>
    failed.has(source) ? [name] : [],
  );
  if (names.length === 0) return null;
  const what = names.join(" and ");
  return context === "route"
    ? `Couldn't update ${what}; this route may not avoid current threats`
    : `Couldn't update ${what}; threats shown may be out of date`;
}

const HOUR_MS = 3_600_000;
/** Ages from this many hours up are given in days. */
const HOURS_SHOWN_AS_DAYS = 48;

/** An age in whole hours, or in whole days from two days up. */
function formatAge(ageMs: number): string {
  const hours = Math.max(1, Math.floor(ageMs / HOUR_MS));
  if (hours >= HOURS_SHOWN_AS_DAYS) return `${Math.floor(hours / 24)} days`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/**
 * The route-preview notice for sources whose cached data is stale (#340).
 *
 * @returns E.g. "Fire perimeters last updated 3 days ago; this route may not
 *   avoid current threats", or null when no cached source is past its
 *   refresh interval.
 */
export function staleThreatMessage(
  dataAsOf: Partial<Record<ThreatSource, number>>,
  failedSources: Partial<Record<ThreatSource, boolean>>,
  now: number,
): string | null {
  const parts = staleSources(dataAsOf, failedSources, now).map(
    ({ source, ageMs }) =>
      `${SOURCE_NAMES[source]} last updated ${formatAge(ageMs)} ago`,
  );
  if (parts.length === 0) return null;
  const what = parts.join(" and ");
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}; this route may not avoid current threats`;
}

/**
 * Announce `message` through {@link announcePolitely} once each time it
 * changes, not on every render. Null says nothing, and lets the same message
 * be announced again if it comes back.
 *
 * @param message - The text to announce, or null for nothing.
 */
function useAnnounceOnChange(message: string | null): void {
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (message === null) {
      announced.current = null;
      return;
    }
    if (announced.current === message) return;
    announced.current = message;
    announcePolitely(message);
  }, [message]);
}

/**
 * The stale-threat-data line on the route preview, or nothing while every
 * cached source is within its refresh interval (#340).
 *
 * Announced as well as rendered (#381), like the other notices on the route
 * preview: accessibilityLiveRegion is Android-only, and iOS VoiceOver does not
 * announce a view just because it appeared. Queued through announcePolitely,
 * because the dropped-stop, failed-refresh and unavoided-threat notices can
 * announce on the same screen for the same route, and an unqueued announcement
 * on iOS cuts off whichever one is already speaking.
 */
export function StaleThreatNotice(): React.JSX.Element | null {
  const dataAsOf = useThreatStore((s) => s.dataAsOf);
  const failedSources = useThreatStore((s) => s.failedSources);
  const message = staleThreatMessage(dataAsOf, failedSources, Date.now());
  // The message carries the data's age, so a re-render after the age crosses
  // into the next hour (or day) announces the new wording; a re-render within
  // the same hour does not.
  useAnnounceOnChange(message);

  if (message === null) return null;
  return (
    <Text
      style={[styles.text, styles.route]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="threat-stale"
    >
      {message}
    </Text>
  );
}

/**
 * The threat-data status line, or nothing while every source is current.
 *
 * On the route preview it is announced as well as rendered (#411), queued
 * like the other notices there, for the reason {@link StaleThreatNotice}
 * gives. On the map it is not: a background refresh can fail and recover
 * with connectivity while the driver is busy with something else, and
 * whether that should interrupt them is a separate decision.
 */
export function ThreatStatusNotice({
  context,
}: {
  context: NoticeContext;
}): React.JSX.Element | null {
  const failedSources = useThreatStore((s) => s.failedSources);
  const message = threatStatusMessage(failedSources, context);
  const isRoute = context === "route";
  useAnnounceOnChange(isRoute ? message : null);
  if (message === null) return null;
  return (
    <Text
      style={[styles.text, isRoute && styles.route]}
      accessibilityRole={isRoute ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      testID="threat-status"
    >
      {message}
    </Text>
  );
}

/**
 * The map's line for a region with no flood data (#309).
 *
 * Flood zones come only from the region package, and no package carries real
 * FEMA data yet, so with no flood zone loaded the flood layer is not an
 * answer. A failed load is left to {@link ThreatStatusNotice}, which already
 * names it.
 *
 * Known limit: "no flood zone loaded" stands in for "no flood data". That
 * holds only while no package carries real data. A real extract with no
 * high-risk (A/V) zones also loads no zones, so once real FEMA data ships this
 * must key on the package's placeholder flag, not on the zones.
 *
 * @returns "Flood data unavailable offline", or null while flood zones are
 *   loaded or their load failed.
 */
export function floodUnavailableMessage(
  threatZones: readonly ThreatZone[],
  failedSources: Partial<Record<ThreatSource, boolean>>,
): string | null {
  if (failedSources.fema === true) return null;
  if (threatZones.some((t) => t.source === "fema")) return null;
  return "Flood data unavailable offline";
}

/**
 * The flood layer's unavailable line on the map, or nothing while flood
 * zones are loaded (#309). Map only: the route preview's notice stack is
 * already full (#382).
 */
export function FloodDataNotice(): React.JSX.Element | null {
  const threatZones = useThreatStore((s) => s.threatZones);
  const failedSources = useThreatStore((s) => s.failedSources);
  const message = floodUnavailableMessage(threatZones, failedSources);
  if (message === null) return null;
  return (
    <Text
      style={styles.text}
      accessibilityLiveRegion="polite"
      testID="flood-unavailable"
    >
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: {
    ...typography.caption,
    color: colors.warning,
    textAlign: "center",
    marginTop: spacing.xs,
    backgroundColor: colors.surfaceElevated,
    borderRadius: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    overflow: "hidden",
  },
  route: {
    ...typography.body,
    fontWeight: "600",
    textAlign: "left",
    marginTop: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.warning,
  },
});

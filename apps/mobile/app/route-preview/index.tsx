/**
 * Route Preview / Confirmation Screen
 *
 * Tap 3 in the 3-tap flow: shows the calculated route on a map with
 * summary info (distance, ETA, warnings) and a confirm button.
 *
 * - Route polyline on map
 * - Distance and estimated duration
 * - Threat warnings if route passes near danger zones
 * - Resource stops included (if scenario activated)
 * - "Go" to start navigation, "Back" to reconfigure
 */

/* eslint-disable max-lines-per-function -- pre-existing oversized route preview screen with inline summary, warnings, and actions; tracked in docs/tech-debt.md (decompose route preview screen) */
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo } from "react";
import { StyleSheet, View, Text, Pressable, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { withScreenTitle } from "@/components/common/ScreenTitle";
import { BugroutMap } from "@/components/map/BugroutMap";
import { ThreatOverlay } from "@/components/map/ThreatOverlay";
import { DirectionsList } from "@/components/navigation/DirectionsList";
import { RouteViewToggle } from "@/components/navigation/RouteViewToggle";
import { DroppedStopNotice } from "@/components/routing/DroppedStopNotice";
import { FuelRangeField } from "@/components/routing/FuelRangeField";
import { RouteThreatWarnings } from "@/components/routing/RouteThreatWarnings";
import { UnavoidedThreatNotice } from "@/components/routing/UnavoidedThreatNotice";
import { DISCLAIMER_SHORT } from "@/constants/legal";
import { colors, spacing, typography, touchTarget } from "@/constants/theme";
import { routeIntersectsThreat } from "@/services/routing/ThreatAvoidance";
import { useRouteStore } from "@/stores/useRouteStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useThreatStore } from "@/stores/useThreatStore";
import { formatDistance, formatDuration } from "@/utils/geo";

/** Route confirmation screen showing distance, ETA, threats, and Go/Back actions. */
function RoutePreviewScreen(): React.JSX.Element | null {
  const router = useRouter();
  const {
    activeRoute,
    startNavigation,
    routeView,
    setRouteView,
    fuelRangeMeters,
    setFuelRange,
  } = useRouteStore();

  // However the preview closes without Go — its Back button, an iOS swipe, the
  // Android back button — the route was never started, so drop it. It used to
  // stay "active", leaving the map with the Bug Out button hidden, a route
  // drawn, and no way to end a trip that had never begun (#189). Go marks the
  // route active before leaving, so this does not clear a started trip.
  useEffect(
    () => () => {
      const { status, clearRoute } = useRouteStore.getState();
      if (status === "previewing") clearRoute();
    },
    [],
  );
  const { threatZones } = useThreatStore();
  const { units } = useSettingsStore();

  // Check for threats along the route
  const threatWarnings = useMemo(() => {
    if (!activeRoute) return [];
    return threatZones.filter((t) =>
      routeIntersectsThreat(activeRoute.coordinates, t),
    );
  }, [activeRoute, threatZones]);

  // Calculate ETA
  const eta = useMemo(() => {
    if (!activeRoute) return "";
    const arrival = new Date(Date.now() + activeRoute.duration * 1000);
    return arrival.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }, [activeRoute]);

  const handleGo = useCallback(() => {
    if (!activeRoute) return;
    startNavigation();
    router.replace(`/navigation/${activeRoute.id}`);
  }, [activeRoute, router, startNavigation]);

  const handleBack = useCallback(() => {
    router.back();
  }, [router]);

  if (!activeRoute) {
    router.back();
    return null;
  }

  // Count resource waypoints
  const waypointCount =
    activeRoute.legs.length > 1 ? activeRoute.legs.length - 1 : 0;

  return (
    <SafeAreaView style={styles.container}>
      <RouteViewToggle value={routeView} onChange={setRouteView} />
      <View style={styles.mapContainer}>
        {routeView === "directions" ? (
          <DirectionsList route={activeRoute} />
        ) : (
          <BugroutMap
            routeCoordinates={activeRoute.coordinates}
            userLocation={activeRoute.coordinates[0]}
          >
            <ThreatOverlay />
          </BugroutMap>
        )}
      </View>

      {/* Route info panel */}
      <View style={styles.infoPanel}>
        <ScrollView
          style={styles.infoScroll}
          // The panel sits at the bottom of the screen, where the keyboard
          // opens over it, so the fuel range field would be behind the number
          // pad. This insets the scroll view for the keyboard without touching
          // the panel's flex layout above. Android resizes the window itself.
          automaticallyAdjustKeyboardInsets
        >
          {/* Summary row */}
          <View style={styles.summaryRow}>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>
                {formatDistance(activeRoute.distance, units)}
              </Text>
              <Text style={styles.summaryLabel}>Distance</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>
                {formatDuration(activeRoute.duration)}
              </Text>
              <Text style={styles.summaryLabel}>Duration</Text>
            </View>
            <View style={styles.divider} />
            <View style={styles.summaryItem}>
              <Text style={styles.summaryValue}>{eta}</Text>
              <Text style={styles.summaryLabel}>ETA</Text>
            </View>
          </View>

          {/* Route name */}
          <Text style={styles.routeSummary}>via {activeRoute.summary}</Text>

          {/* Resource stops */}
          {waypointCount > 0 && (
            <View style={styles.infoRow}>
              <FontAwesome name="map-pin" size={16} color={colors.accent} />
              <Text style={styles.infoText}>
                {waypointCount} resource stop{waypointCount > 1 ? "s" : ""}{" "}
                included
              </Text>
            </View>
          )}

          {/* Every notice shows, worst first (#382). Those that announce do so
              on first render in this order; the threat warning box does not. */}

          {/* Threat areas the route was not planned around (#337) */}
          <UnavoidedThreatNotice unavoided={activeRoute.unavoidedThreats} />

          {/* Threat warnings, then failed refresh, then stale data */}
          <RouteThreatWarnings threats={threatWarnings} />

          {/* Resource stops the driver asked for and did not get (#341) */}
          <DroppedStopNotice />

          {/* Fuel range, for the warning during navigation (#203) */}
          <FuelRangeField
            value={fuelRangeMeters}
            units={units}
            onChange={setFuelRange}
          />

          {/* Advisory disclaimer */}
          <Text style={styles.disclaimer}>{DISCLAIMER_SHORT}</Text>
        </ScrollView>

        {/* Action buttons */}
        <View style={styles.actions}>
          <Pressable
            testID="route-preview-back-btn"
            style={styles.backButton}
            onPress={handleBack}
            accessibilityLabel="Go back and change destination"
            accessibilityHint="Returns to the destination picker to choose a different destination"
            accessibilityRole="button"
          >
            <Text style={styles.backText}>Back</Text>
          </Pressable>

          <Pressable
            testID="route-preview-go-btn"
            style={styles.goButton}
            onPress={handleGo}
            accessibilityLabel="Go"
            accessibilityHint="Begins turn-by-turn navigation along the previewed route"
            accessibilityRole="button"
          >
            <FontAwesome
              name="location-arrow"
              size={18}
              color={colors.background}
            />
            <Text style={styles.goText}>Go</Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  mapContainer: {
    flex: 1,
  },
  // The panel hugs its content and stops at 45% of the screen. Both halves of
  // that matter: a short route (the common case — no threats, no resource
  // stops) should not leave a band of empty sheet above the buttons, and a
  // route with three threat warnings should not push Go off the bottom.
  infoPanel: {
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    marginTop: -20,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    maxHeight: "45%",
  },
  // flexShrink, NOT flex: 1. This was `flex: 1` and it rendered the whole
  // panel — distance, duration, ETA, the route summary, threat warnings and
  // the advisory disclaimer — at zero height on every device, so the preview
  // was a full-screen map with two buttons under it (E2E run 35137927287).
  //
  // `flex: 1` is shorthand for flexBasis: 0, and infoPanel above has no height
  // of its own: it sizes to its content. A child contributing a basis of 0
  // adds nothing to that content height, so the panel collapsed to the height
  // of the actions row, left no free space for the ScrollView's flexGrow to
  // claim, and mapContainer's own flex: 1 took the screen. maxHeight capped a
  // height that was never established.
  //
  // flexShrink: 1 with the default flexBasis: auto is what the design wants:
  // the ScrollView measures its content, so the panel's intrinsic height is
  // real, and when maxHeight clamps the panel the ScrollView is the one child
  // that gives way — it scrolls, and the actions row (flexShrink: 0 by
  // default) keeps its height and stays reachable.
  infoScroll: {
    flexShrink: 1,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    alignItems: "center",
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  summaryItem: {
    alignItems: "center",
    flex: 1,
  },
  summaryValue: {
    fontSize: 22,
    fontWeight: "700",
    color: colors.textPrimary,
  },
  summaryLabel: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  divider: {
    width: 1,
    height: 32,
    backgroundColor: colors.border,
  },
  routeSummary: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.md,
  },
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingVertical: spacing.sm,
  },
  infoText: {
    ...typography.body,
    color: colors.accent,
  },
  disclaimer: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: spacing.lg,
    fontStyle: "italic",
    lineHeight: 18,
  },
  actions: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingTop: spacing.md,
  },
  backButton: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    minHeight: touchTarget.minHeight,
  },
  backText: {
    ...typography.body,
    fontWeight: "600",
    color: colors.textSecondary,
  },
  goButton: {
    flex: 2,
    flexDirection: "row",
    gap: spacing.sm,
    borderRadius: 8,
    backgroundColor: colors.accent,
    padding: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    minHeight: touchTarget.minHeight,
  },
  goText: {
    fontSize: 18,
    fontWeight: "800",
    color: colors.background,
  },
});

export default withScreenTitle(RoutePreviewScreen, "Route Preview");

/* eslint-disable max-lines-per-function, complexity -- pre-existing oversized map screen with many conditional overlays; tracked in docs/tech-debt.md (decompose map screen) */
import { useRouter } from "expo-router";
import { useState, useEffect } from "react";
import { StyleSheet, View, Text, Pressable } from "react-native";
import Animated, {
  cancelAnimation,
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  Easing,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";

import { DemoLocationBadge } from "@/components/common/DemoLocationBadge";
import { DownloadGuide } from "@/components/common/DownloadGuide";
import { withScreenTitle } from "@/components/common/ScreenTitle";
import { StatusIndicator } from "@/components/common/StatusIndicator";
import { BugroutMap } from "@/components/map/BugroutMap";
import { OfflineMapsButton } from "@/components/map/OfflineMapsButton";
import { ResourceFilterBar } from "@/components/map/ResourceFilterBar";
import { ResourceMarkers } from "@/components/map/ResourceMarkers";
import { ScenarioChips } from "@/components/map/ScenarioChips";
import { ThreatOverlay } from "@/components/map/ThreatOverlay";
import { TripInProgressBanner } from "@/components/navigation/TripInProgressBanner";
import { colors, fab, spacing, statusIndicator } from "@/constants/theme";
import { useDataSync } from "@/hooks/useDataSync";
import { useLocation } from "@/hooks/useLocation";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import * as Haptics from "@/platform/haptics";
import * as NavController from "@/services/navigation/NavigationController";
import { isRegionStale } from "@/services/tiles/TileVersions";
import { useMapStore } from "@/stores/useMapStore";
import { useRouteStore } from "@/stores/useRouteStore";

function MapScreen(): React.JSX.Element {
  const router = useRouter();
  const { position } = useLocation(true);
  useDataSync(); // Background threat/resource refresh
  /*
   * Selectors, not `useRouteStore()`. This screen stays mounted under the tab
   * navigator while the navigation screen is open, so with a whole-store
   * subscription every GPS tick re-rendered the map, its overlays and its
   * markers in the background — NavigationController writes
   * `currentManeuverIndex` once per position update, and nothing here reads
   * it. #189 reports taps lagging "elsewhere" just after navigation starts;
   * this is the "elsewhere".
   */
  const activeRoute = useRouteStore((s) => s.activeRoute);
  const status = useRouteStore((s) => s.status);
  const clearRoute = useRouteStore((s) => s.clearRoute);
  const tilesLoaded = useMapStore((s) => s.tilesLoaded);
  const activeRegion = useMapStore((s) => s.activeRegion);
  const publishedVersions = useMapStore((s) => s.publishedVersions);
  const setDroppedPin = useMapStore((s) => s.setDroppedPin);
  const tileStale = activeRegion
    ? isRegionStale(activeRegion, publishedVersions)
    : false;
  const [showDownloadGuide, setShowDownloadGuide] = useState(!tilesLoaded);

  const isNavigating = status === "active" || status === "rerouting";

  // FAB pulse animation.
  //
  // Suppressed entirely when the system asks for reduced motion. An unending
  // pulse is a vestibular-accessibility problem (WCAG 2.3.3), and it is also
  // why Espresso never sees an idle view hierarchy — every Detox assertion
  // timed out on "not request layout" while this ran. See useReducedMotion.
  const reducedMotion = useReducedMotion();
  const fabScale = useSharedValue(1);
  useEffect(() => {
    if (reducedMotion) {
      cancelAnimation(fabScale);
      fabScale.value = 1;
      return;
    }
    fabScale.value = withRepeat(
      withSequence(
        withTiming(1.05, { duration: 1200, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 1200, easing: Easing.inOut(Easing.ease) }),
      ),
      -1, // infinite
    );
    return () => {
      cancelAnimation(fabScale);
    };
  }, [fabScale, reducedMotion]);
  const fabAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: fabScale.value }],
  }));

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      {/* First-launch download guide */}
      {showDownloadGuide && !tilesLoaded ? (
        <DownloadGuide
          onDismiss={() => {
            setShowDownloadGuide(false);
          }}
        />
      ) : null}

      {/* Online/Offline status */}
      <View style={styles.statusBar}>
        <StatusIndicator />
        <DemoLocationBadge />
      </View>

      {/* Tile download banner */}
      {!tilesLoaded && (
        <Pressable
          testID="tile-download-banner"
          style={styles.tileBanner}
          onPress={() => {
            router.push("/downloads");
          }}
          accessibilityLabel="Download offline maps for your region"
          accessibilityHint="Opens the offline map download manager for your region"
          accessibilityRole="button"
        >
          <Text style={styles.tileBannerText}>
            Download offline maps for your region
          </Text>
        </Pressable>
      )}

      {/* Stale tile warning */}
      {tilesLoaded && tileStale ? (
        <Pressable
          testID="stale-tile-banner"
          style={styles.staleBanner}
          onPress={() => {
            router.push("/downloads");
          }}
          accessibilityLabel="Maps outdated — tap to update"
          accessibilityHint="Opens the download manager to refresh your stored offline maps"
          accessibilityRole="button"
        >
          <Text style={styles.staleBannerText}>
            Maps outdated — tap to update
          </Text>
        </Pressable>
      ) : null}

      {/* Persistent route to more maps once one is downloaded (#174). The
          first-run and stale banners above take this spot when they show, and
          both already lead to Downloads; during a trip it stays out of the way. */}
      {tilesLoaded && !tileStale && !isNavigating ? (
        <OfflineMapsButton
          onPress={() => {
            router.push("/downloads");
          }}
        />
      ) : null}

      {/* Map */}
      <BugroutMap
        userLocation={position}
        routeCoordinates={activeRoute?.coordinates}
        followUser={isNavigating}
        onMapPress={(coord) => {
          if (!isNavigating) {
            // Through the store, not route params: params are also a deep
            // link, and only a tap here may pre-select a destination (#307).
            setDroppedPin(coord);
            router.push("/destination");
          }
        }}
      >
        <ThreatOverlay />
        <ResourceMarkers userLocation={position} />
      </BugroutMap>

      {/* Resource filter toggles */}
      {!isNavigating && (
        <View style={styles.filterBar}>
          <ResourceFilterBar />
        </View>
      )}

      {/* Scenario quick-activate chips */}
      {!isNavigating && (
        <View style={styles.scenarioChips}>
          <ScenarioChips />
        </View>
      )}

      {/* During a trip the FAB is hidden; say so and offer both ways out,
          rather than leave the user with no Bug Out and no Stop (#189). */}
      {isNavigating && activeRoute ? (
        <TripInProgressBanner
          onResume={() => {
            router.push(`/navigation/${activeRoute.id}`);
          }}
          onEnd={() => {
            void NavController.stop();
            clearRoute();
          }}
        />
      ) : null}

      {/* Bug Out FAB — hidden during active navigation */}
      {!isNavigating && (
        <Animated.View style={[styles.fab, fabAnimatedStyle]}>
          <Pressable
            testID="bug-out-fab"
            style={styles.fabInner}
            onPress={() => {
              void Haptics.impact("heavy");
              router.push("/destination");
            }}
            accessibilityLabel="Bug Out — set evacuation destination"
            accessibilityHint="Opens the destination picker to start planning an evacuation route"
            accessibilityRole="button"
          >
            <Text style={styles.fabText}>BUG OUT</Text>
          </Pressable>
        </Animated.View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  statusBar: {
    ...statusIndicator,
    // The demo location badge (#205) stacks under the indicator.
    alignItems: "flex-end",
    gap: spacing.xs,
  },
  tileBanner: {
    position: "absolute",
    top: 60,
    left: spacing.md,
    right: 80,
    zIndex: 10,
    backgroundColor: colors.warning,
    borderRadius: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  tileBannerText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.background,
  },
  staleBanner: {
    position: "absolute",
    top: 60,
    left: spacing.md,
    right: 80,
    zIndex: 10,
    backgroundColor: colors.surfaceElevated,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.warning,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  staleBannerText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.warning,
  },
  filterBar: {
    position: "absolute",
    bottom: 260,
    alignSelf: "center",
    zIndex: 10,
  },
  scenarioChips: {
    position: "absolute",
    bottom: 210,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  fab: {
    position: "absolute",
    bottom: 110,
    alignSelf: "center",
    zIndex: 20,
  },
  fabInner: {
    minWidth: fab.size * 2.2,
    paddingHorizontal: spacing.lg,
    height: fab.size + 8,
    borderRadius: (fab.size + 8) / 2,
    backgroundColor: fab.backgroundColor,
    justifyContent: "center",
    alignItems: "center",
    elevation: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
  },
  fabText: {
    fontSize: 24,
    fontWeight: "900",
    color: colors.textPrimary,
    letterSpacing: 2,
  },
});

export default withScreenTitle(MapScreen, "Map");

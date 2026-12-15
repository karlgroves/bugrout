/**
 * Destination Picker
 *
 * Three input modes:
 * 1. Saved plans, then destinations saved in Settings (quick-select, #187)
 * 2. Address search: the downloaded regions' own indexes first, then
 *    Nominatim (sent when the search is submitted, never while typing — see
 *    services/geocoding/Geocoder.ts, which owns the request and refuses to make
 *    it before the disclaimer is accepted). Nominatim's usage policy forbids
 *    client-side auto-complete outright, so the request is tied to an explicit
 *    submit (#208). When the downloaded maps have matches, nothing is sent
 *    unless the user taps "Search online" (OnDeviceResultsNotice).
 * 3. Recent destinations from SQLite
 *
 * Tapping a destination routes to it and opens the route preview, whose Go is
 * the third tap from launch: Bug Out → destination → Go (spec §7.2, #197). A
 * pin dropped on the map arrives already selected; "Preview route" routes it.
 * The pin comes through the map store, never through route params, because
 * route params are also a `bugrout://destination` deep link (#307).
 */

/* eslint-disable max-lines, max-lines-per-function, complexity -- pre-existing oversized destination picker with inline search/scenario/recent list rendering; tracked in docs/tech-debt.md (decompose destination picker) */
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { useRouter } from "expo-router";
import { useState, useCallback, useEffect } from "react";
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  Pressable,
  FlatList,
  ActivityIndicator,
  Alert,
} from "react-native";

import { LoadingOverlay } from "@/components/common/LoadingOverlay";
import { withScreenTitle } from "@/components/common/ScreenTitle";
import {
  OnDeviceResultsNotice,
  type OnlineMiss,
} from "@/components/routing/OnDeviceResultsNotice";
import { RouteUnavailableNotice } from "@/components/routing/RouteUnavailableNotice";
import { GEOCODER_ATTRIBUTION } from "@/constants/legal";
import { colors, spacing, typography, touchTarget } from "@/constants/theme";
import {
  getRecentDestinations,
  addRecentDestination,
  type RecentDestinationRow,
} from "@/db/queries/preferences";
import {
  getSavedDestinations,
  MAX_SAVED_DESTINATIONS,
  type SavedDestination,
} from "@/db/queries/savedDestinations";
import { useLocation } from "@/hooks/useLocation";
import { useRoute } from "@/hooks/useRoute";
import {
  searchDestinations,
  searchOnline,
  SearchSupersededError,
  type GeocodeResult,
} from "@/services/geocoding/Geocoder";
import { useMapStore } from "@/stores/useMapStore";
import { useScenarioStore } from "@/stores/useScenarioStore";
import { announcePolitely } from "@/utils/announce";
import { placeKey } from "@/utils/geo";

import type { LatLng, Scenario } from "@bugrout/shared";

/** Shortest query that is worth sending to the geocoder. */
const MIN_QUERY_LENGTH = 3;

/** How many recent destinations the picker lists. */
const RECENTS_SHOWN = 5;

/**
 * How many to load: enough to still list {@link RECENTS_SHOWN} after dropping
 * the ones that are saved plans (at most 3, the scenario store's cap) or saved
 * destinations.
 */
const RECENTS_FETCHED = RECENTS_SHOWN + 3 + MAX_SAVED_DESTINATIONS;

/** Destination picker offering scenarios, address search, and recent destinations. */
function DestinationScreen(): React.JSX.Element {
  const router = useRouter();
  const droppedPin = useMapStore((s) => s.droppedPin);
  const setDroppedPin = useMapStore((s) => s.setDroppedPin);
  const { scenarios } = useScenarioStore();
  const { position, getPosition, error: locationError } = useLocation(false);
  const { calculateRoute, calculateRouteWithStops } = useRoute();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  // Set when "Search online" found nothing; the on-device results stay.
  const [onlineMiss, setOnlineMiss] = useState<OnlineMiss | null>(null);
  const [searching, setSearching] = useState(false);
  const [noResults, setNoResults] = useState(false);
  const [recents, setRecents] = useState<RecentDestinationRow[]>([]);
  const [saved, setSaved] = useState<SavedDestination[]>([]);
  const [selectedDest, setSelectedDest] = useState<LatLng | null>(null);
  const [calculating, setCalculating] = useState(false);
  // Why the last Route & Go produced no route, until the selection changes.
  const [routeError, setRouteError] = useState<unknown>(null);
  const [gettingLocation, setGettingLocation] = useState(true);
  // A pin dropped on the map, if the picker was opened with one.
  const [pinDest, setPinDest] = useState<{
    dest: LatLng;
    label: string;
  } | null>(null);

  useEffect(() => {
    setGettingLocation(true);
    getPosition()
      .finally(() => {
        setGettingLocation(false);
      })
      .catch(() => {
        // getPosition surfaces its own error via locationError; swallow here
      });
    // Over-fetch: places that are saved scenarios are dropped from the list,
    // and up to RECENTS_SHOWN must remain after that.
    getRecentDestinations(RECENTS_FETCHED)
      .then(setRecents)
      .catch((err: unknown) => {
        console.error("Failed to load recent destinations", err);
      });
    getSavedDestinations()
      .then(setSaved)
      .catch((err: unknown) => {
        console.error("Failed to load saved destinations", err);
      });
  }, [getPosition]);

  // Auto-select a pin dropped on the map. Only an in-app tap sets it: the
  // picker no longer reads pinLat/pinLng, so a crafted
  // bugrout://destination?pinLat=… link opens an empty picker (#307).
  // Consumed once, so the next Bug Out does not reopen with a stale pin.
  useEffect(() => {
    if (!droppedPin) return;
    const pin = droppedPin;
    setDroppedPin(null);
    const label = `Map pin (${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)})`;
    setSelectedDest(pin);
    setPinDest({ dest: pin, label });
  }, [droppedPin, setDroppedPin]);

  /**
   * Typing sends nothing. Nominatim's usage policy lists client-side
   * auto-complete under "strictly forbidden", so the request waits for an
   * explicit submit rather than for a pause in typing (#208).
   */
  const handleSearchChange = useCallback((text: string) => {
    setQuery(text);
    setResults([]);
    setNoResults(false);
    setOnlineMiss(null);
  }, []);

  /**
   * Run the search the user asked for.
   *
   * Takes the text rather than reading the `query` state so that the keyboard's
   * submit uses the text the field actually submitted, which is the authority
   * on what the user typed.
   *
   * Refuses while a search is already in flight. A second submit is never
   * "superseded" by the geocoder's one-per-second gate — it waits its turn and
   * then sends an identical request — and the cap that matters is the
   * application's, shared by every install, so a double-tap must not spend it
   * twice (#208).
   */
  const runSearch = useCallback(
    (text: string) => {
      if (searching) return;
      const q = text.trim();
      if (q.length < MIN_QUERY_LENGTH) return;
      void searchAddress(q);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- searchAddress is stable (memoized below) and including it would create a declaration-order cycle
    [searching],
  );

  const searchAddress = useCallback(async (q: string) => {
    setSearching(true);
    setNoResults(false);
    setOnlineMiss(null);
    try {
      // Gated on the disclaimer inside the service: this is the only place a
      // user-typed string leaves the device, and the disclaimer is where the
      // policy disclosing that is shown.
      const found = await searchDestinations(q);
      setResults(found);
      setNoResults(found.length === 0);
      // The list changes without focus moving, so say what changed.
      announcePolitely(resultsAnnouncement(found, q));
    } catch (err) {
      // A newer search took this one's turn; it will update the list.
      if (err instanceof SearchSupersededError) return;
      setResults([]);
    }
    setSearching(false);
  }, []);

  /**
   * "Search online", after on-device results: the only way a query that the
   * downloaded maps matched reaches Nominatim (#208). When it finds nothing,
   * or cannot be sent, the on-device results stay and the notice says so.
   */
  const searchAddressOnline = useCallback(async () => {
    const q = query.trim();
    if (searching || q.length < MIN_QUERY_LENGTH) return;
    setSearching(true);
    try {
      const found = await searchOnline(q);
      if (found.length > 0) setResults(found);
      setOnlineMiss(found.length > 0 ? null : "none");
      announcePolitely(
        found.length > 0
          ? resultsAnnouncement(found, q)
          : "Nothing more found online",
      );
    } catch (err) {
      // Superseded means another search answers; anything else is a miss.
      // Either way this search is over, so the button must not stay locked.
      if (!(err instanceof SearchSupersededError)) {
        setOnlineMiss("failed");
        announcePolitely("Couldn't search online");
      }
    }
    setSearching(false);
  }, [query, searching]);

  /**
   * Route to a destination and open the preview. Called by tapping any
   * destination row, so choosing one is tap 2 and the preview's Go is tap 3.
   */
  const routeTo = useCallback(
    async (dest: LatLng, label: string, scenario: Scenario | null) => {
      setSelectedDest(dest);
      setRouteError(null);
      setCalculating(true);

      // A tap right after opening the picker can beat the first GPS fix;
      // wait for it rather than refuse.
      const origin = position ?? (await getPosition())?.position ?? null;
      if (!origin) {
        setCalculating(false);
        Alert.alert(
          "Location Unavailable",
          "Your current location could not be determined. Please ensure location services are enabled and try again.",
          [
            {
              text: "Retry",
              onPress: () => {
                void getPosition();
              },
            },
            { text: "Cancel", style: "cancel" },
          ],
        );
        return;
      }

      // Bookkeeping must never block the route. Unguarded, a rejected write
      // (a full disk is plausible after multi-GB map downloads) escaped this
      // un-awaited callback with `calculating` still true, leaving the screen
      // behind an undismissable "Calculating route…" overlay (#307).
      await addRecentDestination({
        label: label || `${dest.lat.toFixed(4)}, ${dest.lng.toFixed(4)}`,
        lat: dest.lat,
        lng: dest.lng,
        usedAt: Date.now(),
      }).catch((err: unknown) => {
        console.error("Failed to save recent destination", err);
      });

      const avoid =
        scenario && scenario.avoidZones.length > 0
          ? { avoidPolygons: scenario.avoidZones }
          : undefined;
      try {
        if (scenario?.resourceStops.some((r) => r.enabled)) {
          await calculateRouteWithStops(
            origin,
            dest,
            scenario.resourceStops,
            avoid,
          );
        } else {
          await calculateRoute(origin, dest, avoid);
        }
        router.replace("/route-preview");
      } catch (err) {
        // No fallback route: say why there isn't one (#190).
        setCalculating(false);
        setRouteError(err);
      }
    },
    [position, getPosition, calculateRoute, calculateRouteWithStops, router],
  );

  // Too short to be worth a request, or one is already on its way.
  const searchDisabled = query.trim().length < MIN_QUERY_LENGTH || searching;

  const isSelected = (lat: number, lng: number): boolean =>
    selectedDest !== null &&
    selectedDest.lat === lat &&
    selectedDest.lng === lng;

  return (
    <View style={styles.container}>
      <LoadingOverlay visible={calculating} message="Calculating route..." />

      {/* Search input */}
      <View style={styles.searchRow}>
        <Pressable
          onPress={() => {
            runSearch(query);
          }}
          disabled={searchDisabled}
          style={[styles.searchButton, searchDisabled && styles.searchDisabled]}
          accessibilityRole="button"
          accessibilityLabel="Search"
          accessibilityHint="Looks up the address you typed"
          accessibilityState={{ disabled: searchDisabled }}
          testID="destination-search-submit"
        >
          <FontAwesome name="search" size={16} color={colors.textMuted} />
        </Pressable>
        <TextInput
          style={styles.searchInput}
          placeholder="Search address or city..."
          placeholderTextColor={colors.textMuted}
          value={query}
          onChangeText={handleSearchChange}
          onSubmitEditing={(e) => {
            runSearch(e.nativeEvent.text);
          }}
          accessibilityLabel="Search for an address"
          accessibilityHint="Type at least three characters, then search to look up matching addresses and cities"
          returnKeyType="search"
          testID="destination-search-input"
        />
        {query.length > 0 && (
          <Pressable
            onPress={() => {
              setQuery("");
              setResults([]);
              setNoResults(false);
            }}
            style={styles.clearButton}
            accessibilityLabel="Clear search"
            accessibilityHint="Clears the search field and removes the current results"
          >
            <FontAwesome
              name="times-circle"
              size={18}
              color={colors.textMuted}
            />
          </Pressable>
        )}
      </View>

      {searching ? (
        <ActivityIndicator style={styles.spinner} color={colors.accent} />
      ) : null}

      {results.length > 0 ? (
        <Text style={styles.attribution} testID="search-attribution">
          {GEOCODER_ATTRIBUTION}
        </Text>
      ) : null}

      {results[0]?.source === "device" ? (
        <OnDeviceResultsNotice
          onSearchOnline={() => {
            void searchAddressOnline();
          }}
          disabled={searching}
          onlineMiss={onlineMiss}
        />
      ) : null}

      {noResults && !searching ? (
        <View style={styles.noResults}>
          <FontAwesome name="map-marker" size={20} color={colors.textMuted} />
          <Text style={styles.noResultsText}>
            No results found for "{query}"
          </Text>
        </View>
      ) : null}

      <FlatList
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        data={buildListData(results, scenarios, saved, recents)}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => {
          if (item._type === "header") {
            // aria-level 2 so these nest under the screen title rather than
            // becoming a second h1: react-native-web maps a bare
            // accessibilityRole="header" to <h1>.
            return (
              <Text
                style={styles.sectionTitle}
                accessibilityRole="header"
                aria-level={2}
              >
                {item.label}
              </Text>
            );
          }

          if (item._type === "search") {
            return (
              <Pressable
                style={[
                  styles.resultRow,
                  isSelected(item.lat, item.lng) && styles.selectedRow,
                ]}
                onPress={() => {
                  void routeTo(
                    { lat: item.lat, lng: item.lng },
                    item.shortName,
                    null,
                  );
                }}
                disabled={calculating}
                accessibilityRole="button"
                accessibilityLabel={`Use destination: ${item.shortName}`}
                accessibilityHint={`${item.displayName}. Shows the route preview`}
                accessibilityState={{
                  selected: isSelected(item.lat, item.lng),
                }}
                testID={`search-result-${item.lat}`}
              >
                <View style={styles.resultContent}>
                  <Text style={styles.resultText} numberOfLines={1}>
                    {item.shortName}
                  </Text>
                  <Text style={styles.resultDetail} numberOfLines={1}>
                    {item.displayName}
                  </Text>
                </View>
                {isSelected(item.lat, item.lng) && (
                  <FontAwesome name="check" size={16} color={colors.accent} />
                )}
              </Pressable>
            );
          }

          if (item._type === "scenario") {
            const scenario = scenarios.find((s) => s.id === item.id);
            const hasStops = scenario?.resourceStops.some((r) => r.enabled);
            return (
              <Pressable
                style={[
                  styles.resultRow,
                  isSelected(item.lat, item.lng) && styles.selectedRow,
                ]}
                onPress={() => {
                  void routeTo(
                    { lat: item.lat, lng: item.lng },
                    item.name,
                    scenario ?? null,
                  );
                }}
                disabled={calculating}
                accessibilityRole="button"
                accessibilityLabel={`Use plan: ${item.name}`}
                accessibilityHint={
                  hasStops
                    ? "Routes via your configured fuel and water stops and shows the route preview"
                    : "Routes directly to this plan's destination and shows the route preview"
                }
                accessibilityState={{
                  selected: isSelected(item.lat, item.lng),
                }}
              >
                <View style={styles.resultContent}>
                  <Text style={styles.resultText}>
                    <FontAwesome
                      name="bookmark"
                      size={13}
                      color={colors.accent}
                    />{" "}
                    {item.name}
                  </Text>
                  {hasStops ? (
                    <Text style={styles.scenarioMeta}>
                      Includes resource stops
                    </Text>
                  ) : null}
                </View>
                {isSelected(item.lat, item.lng) && (
                  <FontAwesome name="check" size={16} color={colors.accent} />
                )}
              </Pressable>
            );
          }

          // A saved destination or a recent one: a place with no stops.
          const isSaved = item._type === "saved";
          return (
            <Pressable
              style={[
                styles.resultRow,
                isSelected(item.lat, item.lng) && styles.selectedRow,
              ]}
              onPress={() => {
                void routeTo(
                  { lat: item.lat, lng: item.lng },
                  item.label,
                  null,
                );
              }}
              disabled={calculating}
              accessibilityRole="button"
              accessibilityLabel={`Use ${isSaved ? "saved" : "recent"} destination: ${item.label}`}
              accessibilityHint={
                isSaved
                  ? "Routes to this destination you saved in Settings and shows the route preview"
                  : "Routes to this previously used destination and shows the route preview"
              }
              accessibilityState={{ selected: isSelected(item.lat, item.lng) }}
            >
              <View style={styles.resultContent}>
                <Text style={styles.resultText}>
                  <FontAwesome
                    name={isSaved ? "map-marker" : "clock-o"}
                    size={13}
                    color={isSaved ? colors.accent : colors.textMuted}
                  />{" "}
                  {item.label}
                </Text>
              </View>
              {isSelected(item.lat, item.lng) && (
                <FontAwesome name="check" size={16} color={colors.accent} />
              )}
            </Pressable>
          );
        }}
      />

      {/* Status messages */}
      {gettingLocation ? (
        <View style={styles.statusRow}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={styles.statusText}>Getting your location...</Text>
        </View>
      ) : null}
      {!gettingLocation && !position && locationError ? (
        <Pressable
          accessibilityRole="button"
          style={styles.statusRow}
          onPress={() => getPosition()}
        >
          <FontAwesome
            name="exclamation-circle"
            size={14}
            color={colors.warning}
          />
          <Text style={styles.statusText}>
            Location unavailable — tap to retry
          </Text>
        </Pressable>
      ) : null}
      {!gettingLocation && position && !selectedDest ? (
        <Text style={styles.statusText}>
          Search for an address or select a plan above
        </Text>
      ) : null}
      {routeError ? <RouteUnavailableNotice error={routeError} /> : null}

      {/* A pin dropped on the map arrives selected; this routes it. Rows
          route themselves when tapped, so nothing else needs the button. It
          says "Preview" because that is what it opens: Go is on the preview. */}
      {pinDest ? (
        <Pressable
          style={styles.confirmButton}
          onPress={() => {
            void routeTo(pinDest.dest, pinDest.label, null);
          }}
          disabled={calculating}
          accessibilityLabel="Preview route"
          accessibilityHint="Calculates the evacuation route to the dropped pin and shows the route preview"
          accessibilityRole="button"
          testID="preview-route-button"
        >
          <FontAwesome
            name="location-arrow"
            size={16}
            color={colors.background}
          />
          <Text style={styles.confirmText}>Preview route</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * What a screen reader hears when search results arrive.
 *
 * @param found - The results.
 * @param q - What was searched for.
 * @returns The announcement.
 */
function resultsAnnouncement(found: GeocodeResult[], q: string): string {
  if (found.length === 0) return `No results found for ${q}`;
  const count = `${String(found.length)} ${found.length === 1 ? "result" : "results"}`;
  return found[0]?.source === "device"
    ? `${count} from your downloaded maps. Search online is available.`
    : `${count} found`;
}

/** Build the heterogeneous list data. */
function buildListData(
  results: GeocodeResult[],
  scenarios: Scenario[],
  saved: SavedDestination[],
  recents: RecentDestinationRow[],
) {
  // A place that is already a saved plan or saved destination isn't listed
  // again as a recent.
  const savedPlaces = new Set([
    ...scenarios.map((s) => placeKey(s.destination)),
    ...saved.map((d) => placeKey(d.point)),
  ]);
  const shownRecents = recents
    .filter((r) => !savedPlaces.has(placeKey(r)))
    .slice(0, RECENTS_SHOWN);

  return [
    ...results.map((r) => ({
      _type: "search" as const,
      id: `search-${r.lat}-${r.lng}`,
      ...r,
    })),
    ...(scenarios.length > 0
      ? [
          {
            _type: "header" as const,
            id: "__scenarios__",
            label: "Saved Plans",
            lat: 0,
            lng: 0,
          },
        ]
      : []),
    ...scenarios.map((s) => ({
      _type: "scenario" as const,
      id: s.id,
      name: s.name,
      lat: s.destination.lat,
      lng: s.destination.lng,
    })),
    // Ahead of recents: entered calmly in advance, so one tap away (#187).
    ...(saved.length > 0
      ? [
          {
            _type: "header" as const,
            id: "__saved__",
            label: "Saved Destinations",
            lat: 0,
            lng: 0,
          },
        ]
      : []),
    ...saved.map((d) => ({
      _type: "saved" as const,
      id: `saved-${d.id}`,
      label: d.name,
      lat: d.point.lat,
      lng: d.point.lng,
    })),
    ...(shownRecents.length > 0
      ? [
          {
            _type: "header" as const,
            id: "__recents__",
            label: "Recent Destinations",
            lat: 0,
            lng: 0,
          },
        ]
      : []),
    ...shownRecents.map((r) => ({
      _type: "recent" as const,
      id: r.id,
      label: r.label ?? `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}`,
      lat: r.lat,
      lng: r.lng,
    })),
  ];
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    padding: spacing.md,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surfaceElevated,
    borderRadius: 8,
    paddingHorizontal: spacing.md,
  },
  searchButton: {
    marginRight: spacing.sm,
    alignItems: "center",
    justifyContent: "center",
    minWidth: touchTarget.minHeight,
    minHeight: touchTarget.minHeight,
  },
  // The only visual cue that the control is inert; the icon itself is already
  // drawn in the muted colour, so colour alone cannot carry the state.
  searchDisabled: {
    opacity: 0.4,
  },
  attribution: {
    ...typography.caption,
    color: colors.textMuted,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  searchInput: {
    flex: 1,
    paddingVertical: spacing.md,
    ...typography.body,
    color: colors.textPrimary,
    minHeight: touchTarget.minHeight,
  },
  clearButton: {
    padding: spacing.sm,
  },
  spinner: {
    marginTop: spacing.md,
  },
  noResults: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.lg,
    justifyContent: "center",
  },
  noResultsText: {
    ...typography.caption,
    color: colors.textMuted,
  },
  list: {
    flex: 1,
    marginTop: spacing.sm,
  },
  sectionTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 1,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  resultRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surfaceElevated,
    borderRadius: 8,
    padding: spacing.md,
    marginBottom: spacing.xs,
    minHeight: touchTarget.minHeight,
  },
  selectedRow: {
    borderWidth: 2,
    borderColor: colors.accent,
  },
  resultContent: {
    flex: 1,
  },
  resultText: {
    ...typography.body,
  },
  resultDetail: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  scenarioMeta: {
    ...typography.caption,
    color: colors.accent,
    marginTop: 2,
  },
  confirmButton: {
    flexDirection: "row",
    gap: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: 8,
    padding: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    minHeight: touchTarget.minHeight,
    marginTop: spacing.md,
  },
  confirmText: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.background,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
  },
  statusText: {
    ...typography.caption,
    color: colors.textMuted,
    textAlign: "center",
    paddingVertical: spacing.xs,
  },
});

export default withScreenTitle(DestinationScreen, "Set Destination");

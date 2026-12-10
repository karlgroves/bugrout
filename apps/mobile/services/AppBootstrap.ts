/**
 * App Bootstrap
 *
 * Initializes the app on launch:
 * 0. Initialize analytics
 * 1. Initialize SQLite database
 * 2. Load persisted settings into Zustand stores
 * 3. Load saved scenarios
 * 4. Check downloaded tile freshness
 * 5. Load cached threats and resources
 * 6. Determine if onboarding is needed
 *
 * Between 2 and 3 it reports a failed database integrity check (#309) and
 * decides whether the root layout shows the one-time "saved data may be
 * damaged" notice. If step 2 itself fails, it does this before rejecting.
 */

import { getDatabase } from "@/db/database";
import { getPreference, setPreference } from "@/db/queries/preferences";
import { getScenarios } from "@/db/queries/scenarios";
import { initAnalytics, track, Events } from "@/platform/analytics";
import {
  initCrashReporting,
  setRegionContext,
} from "@/services/CrashReporting";
import { reportDatabaseIntegrity } from "@/services/DatabaseIntegrity";
import { loadMockDemoData } from "@/services/MockDemoData";
import { loadCachedResources } from "@/services/resources/ResourceSync";
import { startSettingsPersistence } from "@/services/SettingsPersistence";
import { loadCachedThreats } from "@/services/threats/ThreatSync";
import {
  getDownloadedRegions,
  getStaleRegions,
} from "@/services/tiles/TileManager";
import { initValhalla } from "@/services/valhalla/ValhallaModule";
import { planValhallaInit } from "@/services/valhalla/ValhallaTiles";
import { useMapStore } from "@/stores/useMapStore";
import { useScenarioStore } from "@/stores/useScenarioStore";
import { useSettingsStore } from "@/stores/useSettingsStore";

/**
 *
 */
export interface BootstrapResult {
  needsOnboarding: boolean;
  hasDownloadedTiles: boolean;
  staleTileCount: number;
  /** Show the one-time notice that saved data may be damaged (#309). */
  dataDamageNotice: boolean;
}

/**
 * Run the full app bootstrap sequence.
 * Call this once during app startup (in root layout).
 */
export async function bootstrap(): Promise<BootstrapResult> {
  // 0. Initialize analytics
  initAnalytics(process.env.EXPO_PUBLIC_POSTHOG_KEY);

  // 1. Initialize database (creates tables if needed)
  await getDatabase();

  // 2. Load persisted settings and start auto-persistence
  try {
    await loadSettings();
  } catch (error) {
    // The damaged table can be `preferences` itself. Report before giving up,
    // or the failed check from step 1 is lost on every launch (#410 review).
    // Consent is unknown here, so this goes to the console, never to Sentry.
    await reportDatabaseIntegrity(false);
    throw error;
  }
  startSettingsPersistence();

  // 2a. Crash reporting, once the opt-in is known.
  //
  // This runs after the database and settings rather than first, because the
  // consent decision lives in storage and cannot be read before it is open.
  // The cost is that a failure inside getDatabase() or loadSettings() is not
  // reported to Sentry. That is the right trade: reporting a crash from a user
  // who never agreed to send crash reports is worse than losing the report.
  const crashReportingActive = initCrashReporting(
    useSettingsStore.getState().crashReportingOptIn,
  );

  // 2b. A failed integrity check is reported here, after crash reporting, so
  // it can reach Sentry for a user who opted in. Never deletes anything.
  const dataDamageNotice = await reportDatabaseIntegrity(crashReportingActive);

  // 3. Load saved scenarios
  const scenarios = await getScenarios();
  useScenarioStore.getState().setScenarios(scenarios);

  // 4. Check downloaded tiles
  const regions = await getDownloadedRegions();
  const hasDownloadedTiles = regions.length > 0;
  useMapStore.getState().setTilesLoaded(hasDownloadedTiles);

  const activeRegion = regions[0];
  if (hasDownloadedTiles && activeRegion) {
    // Set the first region as active by default
    useMapStore.getState().setActiveRegion(activeRegion);
    setRegionContext(activeRegion.id);

    // Initialize Valhalla with the active region's routing tiles. Use the
    // in-process engine when this build opted in and offline tiles are present;
    // otherwise fall back to the remote HTTP service.
    try {
      const plan = await planValhallaInit(activeRegion);
      await initValhalla({
        tileDir: plan.tileDir,
        approach: plan.approach,
      });
    } catch (err) {
      console.warn("Valhalla init failed (routing will be unavailable):", err);
    }

    // Load cached data for the active region
    await loadCachedThreats();
    await loadCachedResources(activeRegion.id);
  } else {
    // No region downloaded: route through the HTTP service. Routing never
    // depended on downloaded tiles on that path, but leaving Valhalla
    // uninitialised here is what used to hand every route to the made-up
    // fallback (#190). An unreachable service now reports "offline" instead.
    try {
      await initValhalla({ tileDir: "", approach: "http" });
    } catch (err) {
      console.warn("Valhalla init failed (routing will be unavailable):", err);
    }
  }

  // 5. Load mock demo data when no tiles downloaded (preview mode)
  if (!hasDownloadedTiles) {
    loadMockDemoData();
  }

  // 6. Check for stale tiles
  const staleRegions = await getStaleRegions();

  // 7. Check onboarding state
  const disclaimerAccepted = await getPreference("disclaimer_accepted");
  const needsOnboarding = disclaimerAccepted !== "true";

  return {
    needsOnboarding,
    hasDownloadedTiles,
    staleTileCount: staleRegions.length,
    dataDamageNotice,
  };
}

/**
 * Load persisted settings from SQLite into Zustand store.
 */
async function loadSettings(): Promise<void> {
  const store = useSettingsStore.getState();

  const units = await getPreference("units");
  if (units === "mi" || units === "km") store.setUnits(units);

  const voice = await getPreference("voice_enabled");
  if (voice !== null) store.setVoiceEnabled(voice === "true");

  const battery = await getPreference("battery_optimization");
  if (battery !== null) store.setBatteryOptimization(battery === "true");

  const crowd = await getPreference("crowd_signal_opt_in");
  if (crowd !== null) store.setCrowdSignalOptIn(crowd === "true");

  const crashReporting = await getPreference("crash_reporting_opt_in");
  if (crashReporting !== null) {
    store.setCrashReportingOptIn(crashReporting === "true");
  }
}

/**
 * Mark the disclaimer as accepted.
 */
export async function acceptDisclaimer(): Promise<void> {
  await setPreference("disclaimer_accepted", "true");
  track(Events.DISCLAIMER_ACCEPTED);
}

/**
 * What happens when the database integrity check fails (#309).
 *
 * `db/database.ts` runs `PRAGMA integrity_check` when it opens the file and
 * records any problems. This module acts on that record, and only ever
 * reports: it never deletes, drops or recreates the database. The file holds
 * the user's evacuation plans, emergency contacts and settings, and a damaged
 * index costs far less than losing all of them the night they are needed.
 *
 * - **Report.** To Sentry when crash reporting is on (the user opted in and a
 *   DSN is configured), otherwise to the console, so the failure is never
 *   silent.
 * - **Tell the user once.** A notice says saved data may be damaged and asks
 *   them to check their plans and contacts. It is shown once per damaged
 *   state: the preference below suppresses it on later launches while the
 *   check keeps failing, and is cleared when a check passes, so a new problem
 *   later is announced again.
 */

import { Alert } from "react-native";

import { getIntegrityCheckFailure } from "@/db/database";
import { getPreference, setPreference } from "@/db/queries/preferences";
import { captureError } from "@/services/CrashReporting";

/** Preference that records the notice was shown for the current damage. */
const DATA_DAMAGE_NOTICE_PREF = "db_integrity_notice_shown";

/**
 * Report a failed integrity check, and decide whether the user should be told.
 *
 * Call once per launch, after crash reporting has been initialised.
 *
 * @param crashReportingActive - Whether Sentry was initialised
 *   (`initCrashReporting`'s result). When it was not, the report goes to the
 *   console instead.
 * @returns `true` when the one-time notice should be shown now.
 */
export async function reportDatabaseIntegrity(
  crashReportingActive: boolean,
): Promise<boolean> {
  const problems = getIntegrityCheckFailure();

  if (problems === null) {
    // Sound again (or never damaged): re-arm the notice for any future damage.
    try {
      if ((await getPreference(DATA_DAMAGE_NOTICE_PREF)) === "true") {
        await setPreference(DATA_DAMAGE_NOTICE_PREF, "false");
      }
    } catch {
      // Re-arming can wait for the next launch.
    }
    return false;
  }

  // Report before touching the database again: the reads below can fail on
  // the very file that just failed its check.
  const error = new Error("SQLite integrity_check failed");
  if (crashReportingActive) {
    // SQLite's report names pages, tables and indexes, never row contents.
    captureError(error, { integrityCheck: problems });
  } else {
    console.warn(`[BugRout] ${error.message}:`, problems);
  }

  try {
    if ((await getPreference(DATA_DAMAGE_NOTICE_PREF)) === "true") return false;
    await setPreference(DATA_DAMAGE_NOTICE_PREF, "true");
  } catch {
    // Cannot remember that it was shown. Telling the user again next launch
    // beats not telling them at all.
  }
  return true;
}

/**
 * Tell the user their saved data may be damaged.
 *
 * A native alert, so the screen reader moves to it and reads it without the
 * app announcing anything itself.
 */
export function showDataDamageNotice(): void {
  Alert.alert(
    "Saved data may be damaged",
    "BugRout found a problem with the data saved on this device. Nothing was " +
      "deleted, but some of it may be missing or wrong. Check your evacuation " +
      "plans and emergency contacts before you need them.",
    [{ text: "OK" }],
  );
}

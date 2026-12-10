/**
 * A failed integrity check is reported, and the user is told once (#309).
 *
 * Karl's ruling (2026-12-02): report to Sentry when it is configured, else the
 * existing logger; show a one-time notice that saved data may be damaged; keep
 * the user's data. These cases walk several launches against one preferences
 * store to pin "once".
 */

import { Alert } from "react-native";

import { getCorruptionError, getIntegrityCheckFailure } from "@/db/database";
import { captureError } from "@/services/CrashReporting";
import {
  isDataDamageNoticePending,
  reportDatabaseIntegrity,
  showDataDamageNotice,
} from "@/services/DatabaseIntegrity";

const mockPrefs = new Map<string, string>();
let mockPrefsBroken = false;

jest.mock("@/db/database", () => ({
  getIntegrityCheckFailure: jest.fn(),
  getCorruptionError: jest.fn(),
}));
jest.mock("@/db/queries/preferences", () => ({
  getPreference: jest.fn((key: string) =>
    mockPrefsBroken
      ? Promise.reject(new Error("SQLITE_CORRUPT"))
      : Promise.resolve(mockPrefs.get(key) ?? null),
  ),
  setPreference: jest.fn((key: string, value: string) => {
    if (mockPrefsBroken) return Promise.reject(new Error("SQLITE_CORRUPT"));
    mockPrefs.set(key, value);
    return Promise.resolve();
  }),
}));
jest.mock("@/services/CrashReporting", () => ({
  captureError: jest.fn(),
}));

const mockFailure = getIntegrityCheckFailure as jest.MockedFunction<
  typeof getIntegrityCheckFailure
>;
const mockCorruption = getCorruptionError as jest.MockedFunction<
  typeof getCorruptionError
>;
const mockCaptureError = captureError as jest.MockedFunction<
  typeof captureError
>;
/** The preference that remembers the notice was shown. */
const DATA_DAMAGE_NOTICE_PREF = "db_integrity_notice_shown";
const PROBLEM = [
  "row 1 missing from index sqlite_autoindex_emergency_contacts_1",
];
/** A corruption error the startup hit after the check (the file was kept). */
const CORRUPT = "SQLITE_CORRUPT: database disk image is malformed";

/**
 * One launch as the layout runs it: report, then show the notice if asked.
 *
 * @param crashReportingActive - Passed through to the report.
 * @returns Whether the notice was asked for.
 */
async function launch(crashReportingActive: boolean): Promise<boolean> {
  const show = await reportDatabaseIntegrity(crashReportingActive);
  if (show) await showDataDamageNotice();
  return show;
}

describe("reportDatabaseIntegrity", () => {
  let warn: jest.SpyInstance;
  let alert: jest.SpiedFunction<typeof Alert.alert>;

  beforeEach(() => {
    jest.clearAllMocks();
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    mockPrefs.clear();
    mockPrefsBroken = false;
    mockFailure.mockReturnValue(null);
    mockCorruption.mockReturnValue(null);
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    alert.mockRestore();
  });

  it("does nothing for a sound database", async () => {
    await expect(reportDatabaseIntegrity(true)).resolves.toBe(false);

    expect(mockCaptureError).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("sends a failed check to Sentry when crash reporting is on", async () => {
    mockFailure.mockReturnValue(PROBLEM);

    await reportDatabaseIntegrity(true);

    expect(mockCaptureError).toHaveBeenCalledWith(
      new Error("SQLite integrity_check failed"),
      { integrityCheck: PROBLEM },
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs a failed check to the console when crash reporting is off", async () => {
    mockFailure.mockReturnValue(PROBLEM);

    await reportDatabaseIntegrity(false);

    expect(mockCaptureError).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[BugRout] SQLite integrity_check failed:",
      PROBLEM,
    );
  });

  it("asks for the notice on the first damaged launch only, but reports every one", async () => {
    mockFailure.mockReturnValue(PROBLEM);

    const launches = [
      await launch(false),
      await launch(false),
      await launch(false),
    ];

    expect(launches).toEqual([true, false, false]);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("true");
    expect(alert).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  // #410 review (Major): the notice used to be recorded as shown when it was
  // only decided on. A bootstrap that then rejected never displayed it, and
  // every later launch stayed silent.
  it("does not record the notice as shown until it is displayed", async () => {
    mockFailure.mockReturnValue(PROBLEM);

    await expect(reportDatabaseIntegrity(false)).resolves.toBe(true);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBeUndefined();
    expect(isDataDamageNoticePending()).toBe(true);

    // Never displayed (bootstrap rejected): the next launch asks again.
    await expect(reportDatabaseIntegrity(false)).resolves.toBe(true);

    await showDataDamageNotice();
    expect(isDataDamageNoticePending()).toBe(false);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("true");
    await expect(reportDatabaseIntegrity(false)).resolves.toBe(false);
    expect(isDataDamageNoticePending()).toBe(false);
  });

  it("is not pending for a sound database", async () => {
    await reportDatabaseIntegrity(false);

    expect(isDataDamageNoticePending()).toBe(false);
  });

  it("asks again for new damage after a launch where the check passed", async () => {
    mockFailure.mockReturnValue(PROBLEM);
    await expect(launch(false)).resolves.toBe(true);

    mockFailure.mockReturnValue(null);
    await expect(launch(false)).resolves.toBe(false);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("false");

    mockFailure.mockReturnValue(PROBLEM);
    await expect(launch(false)).resolves.toBe(true);
  });

  it("still reports and tells the user when the preferences cannot be read", async () => {
    mockFailure.mockReturnValue(PROBLEM);
    mockPrefsBroken = true;

    await expect(launch(true)).resolves.toBe(true);
    expect(mockCaptureError).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  // Karl's second ruling (2026-12-02): the older recovery code that deleted
  // the file on a corruption error now keeps it, and is reported and shown
  // exactly like a failed check.
  it("sends a startup corruption error to Sentry when crash reporting is on", async () => {
    mockCorruption.mockReturnValue(CORRUPT);

    await expect(reportDatabaseIntegrity(true)).resolves.toBe(true);

    expect(mockCaptureError).toHaveBeenCalledWith(
      new Error("SQLite database is corrupt"),
      { corruption: CORRUPT },
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs a startup corruption error to the console when crash reporting is off", async () => {
    mockCorruption.mockReturnValue(CORRUPT);

    await expect(reportDatabaseIntegrity(false)).resolves.toBe(true);

    expect(mockCaptureError).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[BugRout] SQLite database is corrupt:",
      CORRUPT,
    );
  });

  it("reports a failed check and a corruption error separately, under one notice", async () => {
    mockFailure.mockReturnValue(PROBLEM);
    mockCorruption.mockReturnValue(CORRUPT);

    const launches = [await launch(true), await launch(true)];

    expect(launches).toEqual([true, false]);
    expect(mockCaptureError).toHaveBeenCalledTimes(4);
  });

  it("does not fail the launch when re-arming cannot write", async () => {
    mockPrefsBroken = true;

    await expect(reportDatabaseIntegrity(true)).resolves.toBe(false);
  });
});

describe("showDataDamageNotice", () => {
  let alert: jest.SpiedFunction<typeof Alert.alert>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrefs.clear();
    mockPrefsBroken = false;
    mockCorruption.mockReturnValue(null);
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  });

  afterEach(() => {
    alert.mockRestore();
  });

  it("says the data may be damaged, that nothing was deleted, and what to check", async () => {
    await showDataDamageNotice();

    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Saved data may be damaged");
    expect(body).toMatch(/Nothing was deleted/);
    expect(body).toMatch(/evacuation plans and emergency contacts/);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("true");
  });

  // #410 review (Minor): after a startup corruption error the session runs in
  // memory, so nothing saved is loaded and nothing entered now is kept.
  // "Check your plans" would send the user to re-create plans that are lost
  // again when the app closes.
  it("says the data could not be opened, and that changes will not be saved, when the session runs in memory", async () => {
    mockCorruption.mockReturnValue(CORRUPT);

    await showDataDamageNotice();

    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Saved data could not be opened");
    expect(body).toMatch(/still on the device/);
    expect(body).toMatch(/will not be saved/);
    expect(body).not.toMatch(/Check your evacuation plans/);
  });

  it("still shows the notice when it cannot record that it did", async () => {
    mockPrefsBroken = true;

    await expect(showDataDamageNotice()).resolves.toBeUndefined();
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

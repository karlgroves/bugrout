/**
 * A failed integrity check is reported, and the user is told once (#309).
 *
 * Karl's ruling (2026-12-02): report to Sentry when it is configured, else the
 * existing logger; show a one-time notice that saved data may be damaged; keep
 * the user's data. These cases walk several launches against one preferences
 * store to pin "once".
 */

import { Alert } from "react-native";

import { getIntegrityCheckFailure } from "@/db/database";
import { captureError } from "@/services/CrashReporting";
import {
  reportDatabaseIntegrity,
  showDataDamageNotice,
} from "@/services/DatabaseIntegrity";

const mockPrefs = new Map<string, string>();
let mockPrefsBroken = false;

jest.mock("@/db/database", () => ({
  getIntegrityCheckFailure: jest.fn(),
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
const mockCaptureError = captureError as jest.MockedFunction<
  typeof captureError
>;
/** The preference that remembers the notice was shown. */
const DATA_DAMAGE_NOTICE_PREF = "db_integrity_notice_shown";
const PROBLEM = [
  "row 1 missing from index sqlite_autoindex_emergency_contacts_1",
];

describe("reportDatabaseIntegrity", () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrefs.clear();
    mockPrefsBroken = false;
    mockFailure.mockReturnValue(null);
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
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
      await reportDatabaseIntegrity(false),
      await reportDatabaseIntegrity(false),
      await reportDatabaseIntegrity(false),
    ];

    expect(launches).toEqual([true, false, false]);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("true");
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("asks again for new damage after a launch where the check passed", async () => {
    mockFailure.mockReturnValue(PROBLEM);
    await expect(reportDatabaseIntegrity(false)).resolves.toBe(true);

    mockFailure.mockReturnValue(null);
    await expect(reportDatabaseIntegrity(false)).resolves.toBe(false);
    expect(mockPrefs.get(DATA_DAMAGE_NOTICE_PREF)).toBe("false");

    mockFailure.mockReturnValue(PROBLEM);
    await expect(reportDatabaseIntegrity(false)).resolves.toBe(true);
  });

  it("still reports and tells the user when the preferences cannot be read", async () => {
    mockFailure.mockReturnValue(PROBLEM);
    mockPrefsBroken = true;

    await expect(reportDatabaseIntegrity(true)).resolves.toBe(true);
    expect(mockCaptureError).toHaveBeenCalledTimes(1);
  });

  it("does not fail the launch when re-arming cannot write", async () => {
    mockPrefsBroken = true;

    await expect(reportDatabaseIntegrity(true)).resolves.toBe(false);
  });
});

describe("showDataDamageNotice", () => {
  it("says the data may be damaged, that nothing was deleted, and what to check", () => {
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation(() => undefined);

    showDataDamageNotice();

    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Saved data may be damaged");
    expect(body).toMatch(/Nothing was deleted/);
    expect(body).toMatch(/evacuation plans and emergency contacts/);
    alert.mockRestore();
  });
});

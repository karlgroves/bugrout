/**
 * Database init recovery must never delete user data (#309).
 *
 * bugrout.db holds scenarios, contacts, settings and the downloaded-maps
 * index. Recovery used to delete it and its WAL files on a corruption error
 * and recreate it empty; Karl's ruling (2026-12-02) is that a damaged file is
 * kept and reported, and the app runs degraded. `deleteAsync` stays mocked so
 * any route back to deleting is caught.
 */

import type * as DatabaseNamespace from "@/db/database";

type DatabaseModule = typeof DatabaseNamespace;

const mockDeleteAsync = jest.fn(
  (_path: string, _options?: { idempotent?: boolean }) => Promise.resolve(),
);
const mockOpenDatabaseAsync = jest.fn();
const mockOpenInMemoryDatabaseAsync = jest.fn();

jest.mock("@/platform/fileSystem", () => ({
  documentDirectory: "file:///docs/",
  deleteAsync: (path: string, options?: { idempotent?: boolean }) =>
    mockDeleteAsync(path, options),
}));
jest.mock("@/platform/sqlite", () => ({
  openDatabaseAsync: (...args: unknown[]) =>
    mockOpenDatabaseAsync(...args) as unknown,
  openInMemoryDatabaseAsync: () => mockOpenInMemoryDatabaseAsync() as unknown,
  isUsingMockDatabase: () => false,
}));

/** The integrity check's answer for a sound file (#309). */
const integrityOk = () => Promise.resolve([{ integrity_check: "ok" }]);

/** A database whose first `execAsync` call rejects with `error`, then works. */
function failingOnce(error: Error) {
  let failed = false;
  return {
    getAllAsync: jest.fn(integrityOk),
    execAsync: jest.fn(() => {
      if (!failed) {
        failed = true;
        return Promise.reject(error);
      }
      return Promise.resolve();
    }),
  };
}

/** Load db/database fresh, so its module-level state resets per test. */
function loadDatabase(): DatabaseModule {
  let mod: DatabaseModule | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- isolateModules needs a require for fresh module state
    mod = require("@/db/database") as DatabaseModule;
  });
  if (!mod) throw new Error("failed to load @/db/database");
  return mod;
}

describe("getDatabase recovery", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("retries a transient failure without deleting the database", async () => {
    const database = failingOnce(new Error("database is locked"));
    mockOpenDatabaseAsync.mockResolvedValue(database);

    await expect(loadDatabase().getDatabase()).resolves.toBe(database);

    expect(mockDeleteAsync).not.toHaveBeenCalled();
  });

  it("keeps a file whose schema cannot be read, and runs this session in memory", async () => {
    const database = failingOnce(
      new Error("SQLITE_CORRUPT: database disk image is malformed"),
    );
    const closeAsync = jest.fn(() => Promise.resolve());
    const memory = { execAsync: jest.fn(() => Promise.resolve()) };
    mockOpenDatabaseAsync.mockResolvedValue({ ...database, closeAsync });
    mockOpenInMemoryDatabaseAsync.mockResolvedValue(memory);

    const mod = loadDatabase();
    await expect(mod.getDatabase()).resolves.toBe(memory);

    expect(mockDeleteAsync).not.toHaveBeenCalled();
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(closeAsync).toHaveBeenCalledTimes(1);
    expect(mod.getCorruptionError()).toMatch(/SQLITE_CORRUPT/);
  });

  // #299: the shim no longer swallows open failures, so they reach here.
  it("keeps a corrupt file that fails to open, and runs this session in memory", async () => {
    const memory = { execAsync: jest.fn(() => Promise.resolve()) };
    mockOpenDatabaseAsync.mockRejectedValue(
      new Error("SQLITE_NOTADB: file is not a database"),
    );
    mockOpenInMemoryDatabaseAsync.mockResolvedValue(memory);

    const mod = loadDatabase();
    await expect(mod.getDatabase()).resolves.toBe(memory);

    expect(mockDeleteAsync).not.toHaveBeenCalled();
    // No retry: the damage is on disk, and reopening it changes nothing.
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(mod.getCorruptionError()).toBe(
      "SQLITE_NOTADB: file is not a database",
    );
  });

  it("records no corruption for a transient failure", async () => {
    mockOpenDatabaseAsync.mockResolvedValue(
      failingOnce(new Error("database is locked")),
    );

    const mod = loadDatabase();
    await mod.getDatabase();

    expect(mod.getCorruptionError()).toBeNull();
  });

  it("falls back to an in-memory database, not a second file, when opening keeps failing", async () => {
    const memory = { execAsync: jest.fn(() => Promise.resolve()) };
    mockOpenDatabaseAsync.mockRejectedValue(
      new Error("SQLITE_CANTOPEN: unable to open database file"),
    );
    mockOpenInMemoryDatabaseAsync.mockResolvedValue(memory);

    await expect(loadDatabase().getDatabase()).resolves.toBe(memory);

    const opened = mockOpenDatabaseAsync.mock.calls.map(
      ([name]) => name as string,
    );
    expect(opened).toEqual(["bugrout.db", "bugrout.db"]);
    expect(mockDeleteAsync).not.toHaveBeenCalled();
  });
});

/**
 * Database init recovery must never delete user data on a transient error.
 *
 * The recovery path deletes bugrout.db — scenarios, contacts, settings and the
 * downloaded-maps index. It was dormant while `documentDirectory` was a mock
 * path; with the real path it is live, so what triggers it matters.
 */

import type * as DatabaseNamespace from "@/db/database";

type DatabaseModule = typeof DatabaseNamespace;

const DOCS = "file:///docs/";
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

  it("deletes the database and its WAL files when the file is corrupt", async () => {
    const database = failingOnce(
      new Error("SQLITE_CORRUPT: database disk image is malformed"),
    );
    mockOpenDatabaseAsync.mockResolvedValue(database);

    await expect(loadDatabase().getDatabase()).resolves.toBe(database);

    const deleted = mockDeleteAsync.mock.calls.map(([path]) => path);
    expect(deleted).toEqual([
      `${DOCS}SQLite/bugrout.db`,
      `${DOCS}SQLite/bugrout.db-wal`,
      `${DOCS}SQLite/bugrout.db-shm`,
    ]);
  });

  // #299: the shim no longer swallows open failures, so they reach here.
  it("deletes a corrupt file that fails to open, then reopens it", async () => {
    const database = {
      execAsync: jest.fn(() => Promise.resolve()),
      getAllAsync: jest.fn(integrityOk),
    };
    mockOpenDatabaseAsync
      .mockRejectedValueOnce(new Error("SQLITE_NOTADB: file is not a database"))
      .mockResolvedValueOnce(database);

    await expect(loadDatabase().getDatabase()).resolves.toBe(database);

    expect(mockDeleteAsync).toHaveBeenCalledWith(`${DOCS}SQLite/bugrout.db`, {
      idempotent: true,
    });
    expect(mockOpenInMemoryDatabaseAsync).not.toHaveBeenCalled();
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

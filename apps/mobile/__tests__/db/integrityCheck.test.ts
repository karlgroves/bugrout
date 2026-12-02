/**
 * The integrity check's result is read, and a failure never deletes data (#309).
 *
 * `PRAGMA integrity_check` used to run through `execAsync`, which throws the
 * result rows away, so a damaged database looked exactly like a sound one.
 * Karl's ruling (2026-12-02): on a failed check, report it and tell the user;
 * never drop or recreate the database, which holds their plans and contacts.
 *
 * The first block runs the real `getDatabase()` against a real SQLite file
 * (Node's built-in `node:sqlite`) that has been damaged byte by byte, the way
 * flash storage damages it. The second covers the error branches with mocks.
 * The third applies Karl's second ruling (same day) to the older recovery code,
 * which deleted and recreated the file when a later startup step hit a
 * corruption error: it runs from a damaged file through the report and the
 * one-time notice decision, and checks the file is still there, unchanged.
 */

/* eslint-disable security/detect-non-literal-fs-filename -- temp directories this test creates */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type * as DatabaseNamespace from "@/db/database";
import type * as PreferencesNamespace from "@/db/queries/preferences";
import type * as IntegrityNamespace from "@/services/DatabaseIntegrity";

type DatabaseModule = typeof DatabaseNamespace;
type PreferencesModule = typeof PreferencesNamespace;
type IntegrityModule = typeof IntegrityNamespace;

/** The subset of `node:sqlite` these tests use. */
interface NodeStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): { changes: number | bigint };
}
interface NodeDatabase {
  exec(sql: string): void;
  prepare(sql: string): NodeStatement;
  close(): void;
}
interface NodeSqlite {
  DatabaseSync: new (file: string) => NodeDatabase;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports -- node:sqlite is a Node-only builtin with no type package in this workspace
const { DatabaseSync } = require("node:sqlite") as NodeSqlite;

let dbDir = "";
const mockDeleteAsync = jest.fn(
  (_path: string, _options?: { idempotent?: boolean }) => Promise.resolve(),
);
const mockOpenDatabaseAsync = jest.fn();
const mockOpenInMemoryDatabaseAsync = jest.fn();

jest.mock("@/platform/fileSystem", () => ({
  documentDirectory: "file:///docs/",
  deleteAsync: (filePath: string, options?: { idempotent?: boolean }) =>
    mockDeleteAsync(filePath, options),
}));
jest.mock("@/services/CrashReporting", () => ({
  captureError: jest.fn(),
}));
jest.mock("@/platform/sqlite", () => ({
  openDatabaseAsync: (...args: unknown[]) =>
    mockOpenDatabaseAsync(...args) as unknown,
  openInMemoryDatabaseAsync: () => mockOpenInMemoryDatabaseAsync() as unknown,
  isUsingMockDatabase: () => false,
}));

/**
 * Wrap a real `node:sqlite` database in the async interface expo-sqlite gives
 * the app, so `db/database.ts` and the query modules run unmodified on it.
 */
function asyncAdapter(database: NodeDatabase) {
  return {
    execAsync: (sql: string) => {
      database.exec(sql);
      return Promise.resolve();
    },
    getAllAsync: (sql: string, ...params: unknown[]) =>
      Promise.resolve(database.prepare(sql).all(...params)),
    getFirstAsync: (sql: string, ...params: unknown[]) =>
      Promise.resolve(database.prepare(sql).get(...params) ?? null),
    runAsync: (sql: string, ...params: unknown[]) => {
      const { changes } = database.prepare(sql).run(...params);
      return Promise.resolve({ changes: Number(changes) });
    },
    closeAsync: () => {
      database.close();
      return Promise.resolve();
    },
  };
}

/** Load db/database and its consumers fresh, sharing one module registry. */
function loadModules(): {
  database: DatabaseModule;
  preferences: PreferencesModule;
  integrity: IntegrityModule;
} {
  let database: DatabaseModule | undefined;
  let preferences: PreferencesModule | undefined;
  let integrity: IntegrityModule | undefined;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports -- isolateModules needs a require for fresh module state */
    database = require("@/db/database") as DatabaseModule;
    preferences = require("@/db/queries/preferences") as PreferencesModule;
    integrity = require("@/services/DatabaseIntegrity") as IntegrityModule;
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  if (!database || !preferences || !integrity) {
    throw new Error("failed to load modules");
  }
  return { database, preferences, integrity };
}

/** Serve the on-disk test file to the app's code, resetting the open count. */
function serveRealFile(file: string): void {
  mockOpenDatabaseAsync.mockClear();
  mockOpenDatabaseAsync.mockImplementation(() =>
    Promise.resolve(asyncAdapter(new DatabaseSync(file))),
  );
}

/**
 * Flip one byte of `needle` inside the b-tree page of `indexName`, leaving
 * the table row intact: the index no longer matches its table, which is what
 * `integrity_check` exists to find, and the file still opens.
 */
function damageIndex(file: string, indexName: string, needle: string): void {
  const database = new DatabaseSync(file);
  const pageSize = Number(
    database.prepare("PRAGMA page_size").get()?.page_size,
  );
  const rootPage = Number(
    database
      .prepare("SELECT rootpage FROM sqlite_schema WHERE name = ?")
      .get(indexName)?.rootpage,
  );
  database.close();

  const bytes = fs.readFileSync(file);
  const page = bytes.subarray((rootPage - 1) * pageSize, rootPage * pageSize);
  const at = page.indexOf(needle);
  if (at < 0) throw new Error(`"${needle}" not found in ${indexName}`);
  page.fill("X", at, at + 1);
  fs.writeFileSync(file, bytes);
}

/**
 * Zero the page-type byte of page 1, the root of `sqlite_schema`. The header
 * still says SQLite, but the schema cannot be read, so creating the tables
 * fails with "malformed database schema".
 */
function damageSchemaPage(file: string): void {
  const bytes = fs.readFileSync(file);
  // Page 1's b-tree header starts after the 100-byte file header.
  bytes[100] = 0;
  fs.writeFileSync(file, bytes);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "bugrout-integrity-"));
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dbDir, { recursive: true, force: true });
});

/** A database with the app's schema and one emergency contact, closed. */
async function seededFile(): Promise<string> {
  const file = path.join(dbDir, "bugrout.db");
  serveRealFile(file);
  const { database, preferences } = loadModules();
  await database.getDatabase();
  await preferences.upsertEmergencyContact({
    id: "contact-mom",
    name: "Mom",
    phone: "555-0100",
    sortOrder: 0,
  });
  await (await database.getDatabase()).closeAsync();
  return file;
}

describe("integrity check on a real SQLite file", () => {
  it("records nothing for a sound database", async () => {
    const file = await seededFile();
    serveRealFile(file);

    const { database } = loadModules();
    await database.getDatabase();

    expect(database.getIntegrityCheckFailure()).toBeNull();
  });

  it("reports a damaged index and keeps the file and the user's contact", async () => {
    const file = await seededFile();
    damageIndex(file, "sqlite_autoindex_emergency_contacts_1", "contact-mom");
    serveRealFile(file);

    const { database, preferences } = loadModules();
    await database.getDatabase();

    expect(database.getIntegrityCheckFailure()).toEqual([
      expect.stringMatching(/missing from index sqlite_autoindex_emergency/),
    ]);
    // Opened once, on the real file: no delete, no retry, no in-memory swap.
    expect(mockDeleteAsync).not.toHaveBeenCalled();
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(mockOpenInMemoryDatabaseAsync).not.toHaveBeenCalled();
    await expect(preferences.getEmergencyContacts()).resolves.toEqual([
      { id: "contact-mom", name: "Mom", phone: "555-0100", sortOrder: 0 },
    ]);
  });
});

describe("integrity check error branches", () => {
  /** A database whose integrity check answers with `check`. */
  function databaseWithCheck(check: () => Promise<unknown>) {
    return {
      execAsync: jest.fn(() => Promise.resolve()),
      getAllAsync: jest.fn((sql: string) =>
        sql.includes("integrity_check") ? check() : Promise.resolve([]),
      ),
      runAsync: jest.fn(() => Promise.resolve({ changes: 0 })),
    };
  }

  it("treats a check that throws a corruption error as failed, and deletes nothing", async () => {
    const corrupt = databaseWithCheck(() =>
      Promise.reject(
        new Error("SQLITE_CORRUPT: database disk image is malformed"),
      ),
    );
    mockOpenDatabaseAsync.mockResolvedValue(corrupt);

    const { database } = loadModules();
    await expect(database.getDatabase()).resolves.toBe(corrupt);

    expect(database.getIntegrityCheckFailure()).toEqual([
      "SQLITE_CORRUPT: database disk image is malformed",
    ]);
    expect(mockDeleteAsync).not.toHaveBeenCalled();
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
  });

  it("leaves a transient error to the existing retry, not the damage report", async () => {
    let calls = 0;
    const locked = databaseWithCheck(() => {
      calls++;
      return calls === 1
        ? Promise.reject(new Error("database is locked"))
        : Promise.resolve([{ integrity_check: "ok" }]);
    });
    mockOpenDatabaseAsync.mockResolvedValue(locked);

    const { database } = loadModules();
    await expect(database.getDatabase()).resolves.toBe(locked);

    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(2);
    expect(database.getIntegrityCheckFailure()).toBeNull();
    expect(mockDeleteAsync).not.toHaveBeenCalled();
  });

  it("keeps at most ten problem lines", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      integrity_check: `Page ${i}: never used`,
    }));
    mockOpenDatabaseAsync.mockResolvedValue(
      databaseWithCheck(() => Promise.resolve(rows)),
    );

    const { database } = loadModules();
    await database.getDatabase();

    const failure = database.getIntegrityCheckFailure();
    expect(failure).toHaveLength(10);
    expect(failure?.[0]).toBe("Page 0: never used");
  });

  it("treats an empty answer as a failed check, not a pass", async () => {
    mockOpenDatabaseAsync.mockResolvedValue(
      databaseWithCheck(() => Promise.resolve([])),
    );

    const { database } = loadModules();
    await database.getDatabase();

    expect(database.getIntegrityCheckFailure()).toEqual([
      "integrity_check returned no result",
    ]);
  });
});

describe("a corruption error at startup keeps the file (#309)", () => {
  /** In-memory fallback backed by real SQLite, so the rest of the launch runs. */
  function serveMemory(): void {
    mockOpenInMemoryDatabaseAsync.mockImplementation(() =>
      Promise.resolve(asyncAdapter(new DatabaseSync(":memory:"))),
    );
  }

  it("keeps a file whose schema is damaged, runs in memory, and reports it", async () => {
    const file = await seededFile();
    damageSchemaPage(file);
    const before = fs.readFileSync(file);
    serveRealFile(file);
    serveMemory();

    const { database, preferences, integrity } = loadModules();
    await database.getDatabase();

    expect(database.getCorruptionError()).toMatch(/malformed/);
    expect(mockDeleteAsync).not.toHaveBeenCalled();
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(mockOpenInMemoryDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    // Degraded, not broken: the session's database works, starting empty.
    await expect(preferences.getEmergencyContacts()).resolves.toEqual([]);

    await expect(integrity.reportDatabaseIntegrity(false)).resolves.toBe(true);
    expect(jest.mocked(console.warn)).toHaveBeenCalledWith(
      "[BugRout] SQLite database is corrupt:",
      expect.stringMatching(/malformed/),
    );
  });

  it("leaves a file that is not a database untouched, and reports it", async () => {
    const file = await seededFile();
    fs.writeFileSync(file, Buffer.alloc(8192, "A"));
    const before = fs.readFileSync(file);
    serveRealFile(file);
    serveMemory();

    const { database, integrity } = loadModules();
    await database.getDatabase();

    expect(database.getCorruptionError()).toMatch(/not a database/);
    expect(mockDeleteAsync).not.toHaveBeenCalled();
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(mockOpenInMemoryDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    await expect(integrity.reportDatabaseIntegrity(false)).resolves.toBe(true);
  });
});

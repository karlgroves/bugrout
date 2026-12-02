/**
 * SQLite Database Manager
 *
 * Initializes and provides access to the local SQLite database.
 * All offline data persistence goes through this module.
 *
 * Error recovery:
 * - Falls back to in-memory mock only when expo-sqlite is unavailable; an
 *   open failure on a native build reaches this module's recovery ladder
 * - A transient init error (a lock, a full disk) is retried once
 * - A corruption error never deletes, renames or recreates the file (#309).
 *   It is recorded for `getCorruptionError()`, which
 *   `services/DatabaseIntegrity.ts` reports and turns into the same one-time
 *   notice as a failed integrity check. The app then runs degraded: this
 *   session uses an in-memory SQLite database, so it starts with the default
 *   settings and no saved plans or contacts, and the file is left untouched
 *   on disk, to be tried again next launch (or recovered by hand). Only the
 *   open, the WAL switch and the schema can raise one here, and each means
 *   the file cannot be read at all: damage SQLite can read past is reported
 *   by the integrity check below instead, and the data migrations swallow
 *   their own errors
 * - If every attempt fails, runs on an in-memory SQLite database for the
 *   session (`isUsingInMemoryDatabase()` reports it)
 * - All queries are wrapped in try/catch at the caller level
 *
 * Integrity check (#309):
 * - `PRAGMA integrity_check` runs on the first open of the file, and its
 *   result is now read. A check that reports problems is recorded for
 *   `getIntegrityCheckFailure()` and the database is opened as usual. It is
 *   never deleted or recreated for this: the file holds the user's plans,
 *   contacts and settings, and a damaged index is far less harmful than an
 *   empty database. `services/DatabaseIntegrity.ts` reports it and shows the
 *   user a one-time notice
 */

import {
  openDatabaseAsync,
  openInMemoryDatabaseAsync,
  isUsingMockDatabase,
  type SQLiteDatabase,
} from "@/platform/sqlite";

import { runDataMigrations } from "./migrations";
import { CREATE_TABLES_SQL } from "./schema";

const DB_NAME = "bugrout.db";

let db: SQLiteDatabase | null = null;
let initAttempts = 0;
const MAX_INIT_ATTEMPTS = 2;
let integrityFailure: string[] | null = null;
let corruptionError: string | null = null;

/** Most problem lines kept from a failed check; SQLite can list hundreds. */
const MAX_INTEGRITY_LINES = 10;

/**
 * Get or initialize the database connection.
 * Creates all tables on first run.
 * On corruption, keeps the file and runs degraded (see the module comment).
 */
export async function getDatabase(): Promise<SQLiteDatabase> {
  if (db) return db;

  try {
    db = await openDatabaseAsync(DB_NAME);

    if (!isUsingMockDatabase()) {
      await db.execAsync("PRAGMA journal_mode = WAL;");
      integrityFailure = await runIntegrityCheck(db);
    }

    await db.execAsync(CREATE_TABLES_SQL);
    await runDataMigrations(db);
    initAttempts = 0;
    return db;
  } catch (error) {
    if (isCorruptionError(error)) return keepDamagedDatabase(error);

    initAttempts++;
    console.error(
      `[BugRout] Database init failed (attempt ${initAttempts}):`,
      error,
    );

    if (initAttempts < MAX_INIT_ATTEMPTS) {
      db = null;
      // The file holds the user's scenarios, contacts, settings and
      // downloaded-maps index, so a retry never touches it.
      return getDatabase();
    }

    console.warn("[BugRout] Using in-memory database after recovery failure.");
    return openFallbackDatabase();
  }
}

/**
 * Keep a database that reported corruption, record it, and run degraded.
 *
 * This replaced deleting the file and its WAL sidecars and recreating it
 * empty (#309): a retry on a corrupt file used to wipe the user's plans and
 * contacts, which an evacuation app must not do on its own. Retrying would
 * not help either, since the damage is on disk.
 *
 * @param error - The corruption error from opening or initializing.
 * @returns An in-memory database for this session.
 */
async function keepDamagedDatabase(error: unknown): Promise<SQLiteDatabase> {
  corruptionError = error instanceof Error ? error.message : String(error);
  initAttempts = 0;
  console.error(
    "[BugRout] Database is damaged; keeping it and running degraded:",
    error,
  );

  // Close the handle (if the open got that far) without touching the file.
  const unreadable = db;
  db = null;
  try {
    await unreadable?.closeAsync();
  } catch {
    // Closing a damaged file can fail too; the handle is dropped either way.
  }
  return openFallbackDatabase();
}

/**
 * Run this session on an in-memory database.
 *
 * Opening a second named file here would hide the user's data, still in
 * bugrout.db, behind an empty database and send new writes elsewhere.
 *
 * @returns The in-memory database, with the schema created.
 */
async function openFallbackDatabase(): Promise<SQLiteDatabase> {
  db = await openInMemoryDatabaseAsync();
  await db.execAsync(CREATE_TABLES_SQL);
  return db;
}

/**
 * The problems `PRAGMA integrity_check` reported when the database was opened,
 * or `null` when it passed (or did not run: web, Expo Go, the in-memory
 * fallback).
 *
 * @returns Up to {@link MAX_INTEGRITY_LINES} lines of SQLite's report.
 */
export function getIntegrityCheckFailure(): string[] | null {
  return integrityFailure;
}

/**
 * The corruption error that stopped the database from initializing normally
 * this launch, or `null` when there was none. The file was kept; see the
 * module comment for how the app runs degraded.
 *
 * @returns SQLite's error message.
 */
export function getCorruptionError(): string | null {
  return corruptionError;
}

/**
 * Run `PRAGMA integrity_check` and read what it says.
 *
 * The check returns rows rather than throwing: a single `ok` row when the file
 * is sound, otherwise one row per problem. It used to run through `execAsync`,
 * which discards rows, so a failed check was indistinguishable from a passed
 * one and the full read of the file it costs on every launch bought nothing.
 *
 * A check that throws a corruption error counts as a failed check, and the
 * open continues on the file. Any other error (a lock, a full disk) is
 * rethrown, so the existing retry handles it as before.
 *
 * @param database - The just-opened database.
 * @returns The problem lines, or `null` when the check passed.
 */
async function runIntegrityCheck(
  database: SQLiteDatabase,
): Promise<string[] | null> {
  let rows: Record<string, unknown>[];
  try {
    rows = await database.getAllAsync<Record<string, unknown>>(
      "PRAGMA integrity_check;",
    );
  } catch (error) {
    if (!isCorruptionError(error)) throw error;
    return [error instanceof Error ? error.message : String(error)];
  }

  const lines = rows.map((row) => String(Object.values(row)[0]));
  if (lines.length === 1 && lines[0] === "ok") return null;
  // No rows at all is not a pass either: the check always answers.
  return lines.length > 0
    ? lines.slice(0, MAX_INTEGRITY_LINES)
    : ["integrity_check returned no result"];
}

/**
 * Whether an error means the database file itself is unreadable, as opposed
 * to a failure the next attempt might not hit.
 *
 * @param error - The error from opening or initializing the database.
 * @returns `true` for SQLite's corrupt / not-a-database conditions.
 */
function isCorruptionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /SQLITE_CORRUPT|SQLITE_NOTADB|malformed|not a database/i.test(message);
}

export type { SQLiteDatabase };

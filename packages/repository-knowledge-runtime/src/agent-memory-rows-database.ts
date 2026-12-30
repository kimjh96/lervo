// The file that keeps the rows of agents' memory beside the store: where it is, its tables, and
// what happens when it does not read or cannot be written (ADR-1116). What the rows hold, and how
// they follow the store, is agent-memory-rows'.
import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  createPrivateSqliteFile,
  isSqliteLockContention,
  isSqliteUnusableFile,
  openSqliteDatabase,
  OWNER_ONLY_DIRECTORY_MODE,
} from "@lervo/sqlite-connection";

import {
  noteKeptFoldWrite,
  readKeptFoldNote,
  refused,
  type KeptFoldNote,
} from "./kept-fold-file.js";
import { storeMemo } from "./knowledge-store-memo.js";
import { failureCode } from "./work-ledger-fold-database.js";

const DIRECTORY = "agent-memory";
/**
 * The file, named by the form of its rows: code that keeps them in another form, reads the store's
 * events into them by other rules, or finds a text by other words must name another, so it never
 * reads these.
 */
const FILE = "rows-2.sqlite";
const FILE_PARTS = ["", "-wal", "-shm"] as const;
/** Why the rows were last not kept, outside their directory, which may be what refused them. */
const NOTE = "agent-memory-rows-unkept.json";
/** What earlier code kept instead; making the rows removes it (rule_018e7ae8). */
const REPLACED = [
  join(DIRECTORY, "owners.json"),
  "agent-memory-owners-unkept.json",
  ...FILE_PARTS.map((part) => join(DIRECTORY, `rows-1.sqlite${part}`)),
];
/** How long a read waits for another process's write before it answers without the file. */
const BUSY_TIMEOUT_MS = 2_000;

/** Rows that contradict themselves; the file is made again, as one SQLite finds corrupt is. */
export class AgentMemoryRowsDamaged extends Error {}

/** The tables and indexes as SQLite keeps their statements, so a file's own can be compared. */
const FORM = [
  `CREATE TABLE head (
    one INTEGER PRIMARY KEY CHECK (one = 1), seq INTEGER NOT NULL, event_hash TEXT,
    version INTEGER NOT NULL, rule_set_digest TEXT NOT NULL, authority TEXT NOT NULL)`,
  `CREATE TABLE items (
    place INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL,
    proven INTEGER NOT NULL, content_hash TEXT, version INTEGER NOT NULL)`,
  "CREATE INDEX items_owner ON items (owner, proven)",
  `CREATE TABLE versions (
    item_id TEXT NOT NULL, version INTEGER NOT NULL, content_hash TEXT, owner TEXT NOT NULL,
    searched INTEGER NOT NULL, PRIMARY KEY (item_id, version)) WITHOUT ROWID`,
  "CREATE INDEX versions_owner ON versions (owner, searched)",
  "CREATE TABLE owners (owner TEXT PRIMARY KEY, held TEXT NOT NULL) WITHOUT ROWID",
  `CREATE TABLE rules (
    item_id TEXT PRIMARY KEY, kind TEXT NOT NULL, content_hash TEXT NOT NULL) WITHOUT ROWID`,
  "CREATE TABLE requests (request_id TEXT PRIMARY KEY) WITHOUT ROWID",
  `CREATE TABLE texts (
    number INTEGER PRIMARY KEY, agent TEXT NOT NULL, content_hash TEXT NOT NULL,
    item_id TEXT NOT NULL, version INTEGER NOT NULL, conversation TEXT, held TEXT NOT NULL,
    UNIQUE (agent, content_hash))`,
  `CREATE TABLE words (
    number INTEGER PRIMARY KEY, agent TEXT NOT NULL, word BLOB NOT NULL, next BLOB NOT NULL,
    count INTEGER NOT NULL, newest_version INTEGER NOT NULL, newest_text INTEGER NOT NULL,
    held TEXT NOT NULL, UNIQUE (agent, word))`,
  `CREATE TABLE found (
    word INTEGER NOT NULL, version INTEGER NOT NULL, text INTEGER NOT NULL,
    next_version INTEGER NOT NULL, next_text INTEGER NOT NULL,
    PRIMARY KEY (word, version, text)) WITHOUT ROWID`,
] as const;

/** Runs `run` in one transaction that `begin` starts, and undoes it when `run` fails. */
export function transaction<T>(database: DatabaseSync, begin: string, run: () => T): T {
  database.exec(begin);
  let answer: T;
  try {
    answer = run();
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // Intentionally narrow: SQLite ended the transaction itself; the failure above is the reason.
    }
    throw error;
  }
  database.exec("COMMIT");
  return answer;
}

/** Whether the tables are there; a file with others is damaged, whatever its name says. */
function formed(database: DatabaseSync): boolean {
  const kept = database
    .prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid")
    .all() as { sql: string }[];
  if (kept.length === 0) return false;
  if (kept.length !== FORM.length || kept.some(({ sql }, index) => sql !== FORM[index]))
    throw new AgentMemoryRowsDamaged("The tables of agents' memory have another form.");
  return true;
}

/** Makes the tables at once, unless another process did since they were looked for. */
function form(database: DatabaseSync): void {
  transaction(database, "BEGIN IMMEDIATE", () => {
    if (!formed(database)) for (const statement of FORM) database.exec(statement);
  });
}

/** The rows of a store without a directory, or of one whose file could not be used. */
const inMemory = storeMemo<DatabaseSync>();

function memoryDatabase(storage: KnowledgeStoreStorage): DatabaseSync {
  const known = inMemory.get(storage);
  if (known !== undefined) return known;
  const database = openSqliteDatabase(":memory:", {
    busyTimeoutMs: BUSY_TIMEOUT_MS,
    readOnly: false,
  });
  form(database);
  inMemory.set(storage, database);
  return database;
}

function openFile(storeDirectory: string): DatabaseSync {
  const directory = join(storeDirectory, DIRECTORY);
  mkdirSync(directory, { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  // A symbolic link is not taken for the directory.
  if (!lstatSync(directory).isDirectory())
    throw Object.assign(new Error("The rows' directory is not one."), { code: "ENOTDIR" });
  const path = join(directory, FILE);
  createPrivateSqliteFile(path);
  const database = openSqliteDatabase(path, { busyTimeoutMs: BUSY_TIMEOUT_MS, readOnly: false });
  try {
    // The tables come last, so a process killed before them leaves these steps to the next one.
    if (!formed(database)) {
      database.exec("PRAGMA journal_mode = WAL");
      for (const replaced of REPLACED) rmSync(join(storeDirectory, replaced), { force: true });
      form(database);
    }
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function inFile<T>(storeDirectory: string, use: (database: DatabaseSync) => T): T {
  const database = openFile(storeDirectory);
  try {
    return use(database);
  } finally {
    database.close();
  }
}

function damaged(error: unknown): boolean {
  return error instanceof AgentMemoryRowsDamaged || isSqliteUnusableFile(error);
}

/**
 * The rows of one store as one read uses them, however often it does: those kept beside the store,
 * which are made again when they do not read, or, once that file could not be used, rows this process
 * makes in memory. The answer is then the same and only its cost is not, and why is noted beside the
 * store until the file serves again. A read that went on in memory stays there: another process's
 * write lock stops writes and not reads, so the file would answer without what this read kept.
 */
export class AgentMemoryRowsPlace {
  readonly storage: KnowledgeStoreStorage;
  #inMemory: boolean;

  constructor(storage: KnowledgeStoreStorage) {
    this.storage = storage;
    this.#inMemory = storage.directory === undefined;
  }

  run<T>(use: (database: DatabaseSync) => T): T {
    const { storage } = this;
    const { directory } = storage;
    if (this.#inMemory || directory === undefined) return use(memoryDatabase(storage));
    const note = join(directory, NOTE);
    try {
      const answer = inKeptFile(directory, use);
      noteKeptFoldWrite(note, "kept", 0);
      return answer;
    } catch (error) {
      this.#inMemory = true;
      // A failure of the store itself is thrown again here, where the rows are made from it.
      const answer = use(memoryDatabase(storage));
      const reason = isSqliteLockContention(error)
        ? refused("busy")
        : refused("unwritable", { code: failureCode(error) });
      noteKeptFoldWrite(note, reason, placeOf(memoryDatabase(storage)));
      return answer;
    }
  }
}

/** Runs `use` on the file, and once more on a new one when it does not read. */
function inKeptFile<T>(directory: string, use: (database: DatabaseSync) => T): T {
  try {
    return inFile(directory, use);
  } catch (error) {
    if (!damaged(error)) throw error;
    for (const part of FILE_PARTS) rmSync(join(directory, DIRECTORY, FILE + part), { force: true });
    return inFile(directory, use);
  }
}

/** The store event the rows of `database` are at, 0 while they hold none. */
function placeOf(database: DatabaseSync): number {
  const head = database.prepare("SELECT seq FROM head").get() as { seq: number } | undefined;
  return head?.seq ?? 0;
}

/**
 * Why the rows of the store at `storeDirectory` were last not kept, with the store event of that
 * read as `seq`: `null` when they were kept or never tried, `unknown` when the note does not read.
 */
export function readAgentMemoryRowsNote(storeDirectory: string): KeptFoldNote | "unknown" | null {
  return readKeptFoldNote(join(storeDirectory, NOTE));
}

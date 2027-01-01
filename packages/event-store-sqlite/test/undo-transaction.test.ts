import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type EventDraft, SQLiteEventStore } from "../src/index.js";
import { migrateDatabase, storageSchemaVersion } from "../src/migrations.js";

const projectId = "prj_undone01";
const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const event: EventDraft = {
  eventId: "evt_undone01",
  projectId,
  runId: "run_undone01",
  sessionId: "ses_undone01",
  type: "run.requested",
  occurredAt: "2026-12-31T00:00:00Z",
  actor: { kind: "user" },
  schemaVersion: 1,
  policyVersion: digest("a"),
  payload: { requestDigest: digest("b"), role: "developer" },
};

let directory = "";
let path = "";
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-undone-"));
  path = resolve(directory, "events.sqlite");
});
afterEach(() => rm(directory, { recursive: true, force: true }));

function edit(sql: string) {
  const database = new DatabaseSync(path);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}
/** SQLite undoes the whole transaction by itself at this write, as it does on a full disk. */
const failsAt = (write: string) =>
  edit(`CREATE TRIGGER full_disk BEFORE ${write}
    BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END;`);

it("says why an append failed when SQLite has undone it already, and appends again", async () => {
  const store = await SQLiteEventStore.open({ path, projectId });
  try {
    failsAt("INSERT ON events");
    expect(() => store.append(event)).toThrow("database or disk is full");
    expect(store.latestSeq()).toBeNull();
    edit("DROP TRIGGER full_disk");
    expect(store.append(event)).toMatchObject({ event: { seq: 1 } });
  } finally {
    store.close();
  }
});

it("says why a store could not be brought up to date when SQLite has undone it already", async () => {
  (await SQLiteEventStore.open({ path, projectId })).close();
  edit("UPDATE store_meta SET value = '2' WHERE key = 'storage_schema_version'");
  failsAt("UPDATE ON store_meta");
  await expect(SQLiteEventStore.open({ path, projectId })).rejects.toThrow(
    "database or disk is full",
  );
  edit("DROP TRIGGER full_disk");
  (await SQLiteEventStore.open({ path, projectId })).close();
});

it.each(["independent", "nested"] as const)(
  "says why a migration of its %s kind failed when SQLite has undone it already, and migrates again",
  (kind) => {
    const database = new DatabaseSync(path);
    const migrate = () => {
      if (kind === "nested") database.exec("BEGIN IMMEDIATE;");
      migrateDatabase(database, kind);
      if (kind === "nested") database.exec("COMMIT;");
    };
    // SQLite undoes a migration by itself for some writes that fail. No trigger runs on a change of
    // the schema, and max_page_count fails the statement alone, so the test ends the transaction.
    const run = database.exec.bind(database);
    const exec = vi.spyOn(database, "exec").mockImplementation((sql) => {
      if (!sql.includes("CREATE TABLE outbox")) return run(sql);
      run("ROLLBACK;");
      throw new Error("database or disk is full");
    });
    try {
      expect(migrate).toThrow("database or disk is full");
      exec.mockRestore();
      migrate();
      expect(database.prepare("PRAGMA user_version;").get()).toEqual({
        user_version: storageSchemaVersion,
      });
    } finally {
      database.close();
    }
  },
);

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  acquireSqliteFileLock,
  createPrivateSqliteFile,
  restrictSqliteFileToOwner,
  isSqliteLockContention,
  isSqliteUnusableFile,
  openSqliteDatabase,
  sqliteResultName,
  SQLITE_BUSY_TIMEOUT_MS,
  withSqliteFileLock,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function walDatabase(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-sqlite-connection-"));
  roots.push(root);
  const path = resolve(root, "store.sqlite");
  const database = new DatabaseSync(path);
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE items (value INTEGER);");
  database.close();
  return path;
}

/** Another process holds the database exclusively, as a recovering or migrating opener can. */
async function holdExclusively(
  path: string,
  milliseconds: number,
): Promise<{ released: Promise<void> }> {
  const holder = spawn(process.execPath, [
    "-e",
    `const { DatabaseSync } = require("node:sqlite");
     const database = new DatabaseSync(${JSON.stringify(path)});
     database.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO items VALUES (1);");
     process.stdout.write("held\\n");
     setTimeout(() => { database.exec("COMMIT"); database.close(); }, ${milliseconds});`,
  ]);
  await new Promise((ready) => holder.stdout.once("data", ready));
  // Wrapped so that awaiting the hold does not also await its release.
  return { released: new Promise((released) => holder.once("exit", () => released())) };
}

function thrown(statement: () => unknown): unknown {
  try {
    statement();
  } catch (error) {
    return error;
  }
  throw new Error("The statement did not fail.");
}

describe("SQLite connection opening", () => {
  it("waits for another process's lock before the first statement that needs it", async () => {
    const path = await walDatabase();
    const { released } = await holdExclusively(path, 300);
    const started = Date.now();
    const database = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
    database.exec("PRAGMA journal_mode = WAL;");
    expect(database.prepare("SELECT count(*) AS count FROM items").get()).toEqual({ count: 1 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    database.close();
    await released;
  });

  it("fails at once on a held lock when no wait is configured", async () => {
    const path = await walDatabase();
    const { released } = await holdExclusively(path, 300);
    const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
    const locked = thrown(() => database.exec("PRAGMA journal_mode = WAL;"));
    expect(locked).toMatchObject({ message: expect.stringMatching(/locked/u) });
    expect(isSqliteLockContention(locked)).toBe(true);
    await released;
    const missing = thrown(() => database.exec("SELECT * FROM missing"));
    expect(missing).toMatchObject({ message: expect.stringMatching(/no such table/u) });
    expect(isSqliteLockContention(missing)).toBe(false);
    expect(isSqliteLockContention(new Error("database is locked"))).toBe(false);
    database.close();
  });

  it("tells a file that holds no database from one it cannot open or a held lock", async () => {
    const path = await walDatabase();
    const { released } = await holdExclusively(path, 300);
    const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
    const locked = thrown(() => database.exec("PRAGMA journal_mode = WAL;"));
    expect(isSqliteUnusableFile(locked)).toBe(false);
    await released;
    database.close();

    const text = resolve(path, "..", "text.sqlite");
    writeFileSync(text, "not a database, but long enough to look like a header.");
    const notDatabase = thrown(() =>
      openSqliteDatabase(text, { busyTimeoutMs: 0 }).exec("SELECT 1 FROM sqlite_master"),
    );
    expect(notDatabase).toMatchObject({ message: expect.stringMatching(/not a database/u) });
    expect(isSqliteUnusableFile(notDatabase)).toBe(true);

    const closed = resolve(path, "..", "closed.sqlite");
    writeFileSync(closed, "");
    chmodSync(closed, 0o000);
    const unopened = thrown(() => openSqliteDatabase(closed, { busyTimeoutMs: 0 }));
    expect(unopened).toMatchObject({ message: expect.stringMatching(/unable to open/u) });
    expect(isSqliteUnusableFile(unopened)).toBe(false);
    expect(isSqliteUnusableFile(new Error("file is not a database"))).toBe(false);
  });

  it("applies connection options and rejects an invalid wait", async () => {
    const path = await walDatabase();
    const database = openSqliteDatabase(path, { busyTimeoutMs: 1234, readOnly: true });
    expect(database.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 1234 });
    expect(() => database.exec("INSERT INTO items VALUES (2)")).toThrow(/readonly/u);
    database.close();
    for (const busyTimeoutMs of [-1, 1.5, 60_001, Number.NaN])
      expect(() => openSqliteDatabase(path, { busyTimeoutMs })).toThrow(RangeError);
  });
});

describe("a file lock", () => {
  /** What another process gets when it asks for the lock now. */
  const elsewhere = (path: string) =>
    spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
         const database = new DatabaseSync(${JSON.stringify(path)});
         try { database.exec("BEGIN IMMEDIATE"); console.log("taken"); }
         catch (error) { console.log(error.errcode); }`,
      ],
      { encoding: "utf8" },
    ).stdout.trim();

  it("stays held for other processes after a second caller in the holder's process", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    const release = await acquireSqliteFileLock(path);
    expect(elsewhere(path)).toBe("5");
    const refused = await acquireSqliteFileLock(path, { waitMs: 0 }).catch(
      (error: unknown) => error,
    );
    expect(isSqliteLockContention(refused)).toBe(true);
    expect(elsewhere(path)).toBe("5");
    release();
    expect(elsewhere(path)).toBe("taken");
  });

  it("makes no journal while it is held", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    for (let holder = 0; holder < 3; holder += 1) {
      const release = await acquireSqliteFileLock(path);
      expect(existsSync(`${path}-journal`)).toBe(false);
      expect(elsewhere(path)).toBe("5");
      release();
    }
  });

  it("is held without its page while another connection reads, and a later holder keeps it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    createPrivateSqliteFile(path);
    const reader = new DatabaseSync(path);
    reader.exec("BEGIN; SELECT count(*) FROM sqlite_master;");
    const release = await acquireSqliteFileLock(path);
    expect(statSync(path).size).toBe(0);
    expect(elsewhere(path)).toBe("5");
    release();
    reader.close();
    (await acquireSqliteFileLock(path))();
    expect(statSync(path).size).toBeGreaterThan(0);
  });

  it.each([
    ["removed", (root: string) => rmSync(root, { recursive: true })],
    ["made read-only", (root: string) => chmodSync(root, 0o500)],
  ])("gives the work's own answer when its folder is %s meanwhile", async (_, change) => {
    const refusal = new Error("the work's own refusal");
    const held = async (work: () => Promise<string>) => {
      const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
      roots.push(root);
      try {
        return await withSqliteFileLock(resolve(root, "state.lock"), async () => {
          change(root);
          return work();
        });
      } finally {
        if (existsSync(root)) chmodSync(root, 0o700);
      }
    };
    await expect(held(async () => "done")).resolves.toBe("done");
    await expect(held(() => Promise.reject(refusal))).rejects.toBe(refusal);
  });

  it("is free again after its holder was killed", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    const holder = spawn(process.execPath, [
      "--no-warnings",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const database = new DatabaseSync(${JSON.stringify(path)});
       database.exec("BEGIN IMMEDIATE");
       process.stdout.write("held");
       setInterval(() => {}, 1000);`,
    ]);
    const exited = new Promise((done) => holder.once("exit", done));
    await new Promise((ready) => holder.stdout.once("data", ready));
    const refused = await acquireSqliteFileLock(path, { waitMs: 0 }).catch(
      (error: unknown) => error,
    );
    expect(isSqliteLockContention(refused)).toBe(true);
    holder.kill("SIGKILL");
    await exited;
    (await acquireSqliteFileLock(path, { waitMs: 0 }))();
    expect(elsewhere(path)).toBe("taken");
  });

  it("creates its file owner-only and refuses a path that is not a regular file", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    createPrivateSqliteFile(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o400);
    expect(() => createPrivateSqliteFile(path)).toThrow("EACCES");
  });

  it("takes a file others may read from them, and leaves one that is owner-only untouched", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.sqlite");
    createPrivateSqliteFile(path);
    chmodSync(path, 0o644);
    restrictSqliteFileToOwner(path);
    const { mode, ctimeNs } = statSync(path, { bigint: true });
    expect(mode & 0o777n).toBe(0o600n);
    restrictSqliteFileToOwner(path);
    expect(statSync(path, { bigint: true }).ctimeNs).toBe(ctimeNs);
  });

  it.each([
    ["directory", (path: string) => mkdirSync(path)],
    ["link", (path: string) => symlinkSync(`${path}.target`, path)],
  ])("names the code, the path, and the next step when a %s is in the way", async (_, put) => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-file-lock-"));
    roots.push(root);
    const path = resolve(root, "state.lock");
    put(path);
    const refusal = {
      code: "sqlite_path_not_regular_file",
      path,
      message: `sqlite_path_not_regular_file: '${path}' is not a regular file; move it away and try again`,
    };
    expect(() => createPrivateSqliteFile(path)).toThrow(expect.objectContaining(refusal));
    await expect(acquireSqliteFileLock(path)).rejects.toMatchObject(refusal);
  });
});

describe("the name of a SQLite failure", () => {
  it("names a primary result behind its extended code, and numbers one it has no name for", () => {
    expect(sqliteResultName({ code: "ERR_SQLITE_ERROR", errcode: 26 })).toBe("SQLITE_NOTADB");
    expect(sqliteResultName({ errcode: 5 | (2 << 8) })).toBe("SQLITE_BUSY");
    expect(sqliteResultName({ errcode: 1 })).toBe("SQLITE_1");
    expect(sqliteResultName(Object.assign(new Error("x"), { code: "ENOENT" }))).toBeNull();
    expect(sqliteResultName(null)).toBeNull();
  });
});

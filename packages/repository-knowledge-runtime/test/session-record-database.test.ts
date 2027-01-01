// ADR-1217: the small database that hooks keep a session's state in.
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  keepSessionRecords,
  useSessionRecords,
  withKeptSessionRecords,
  type SessionRecordDatabase,
  type SessionRecordKeeper,
  type SessionRecords,
} from "../src/session-record-database.js";

const WAIT_MS = 2_000;
const KIND = "session";
let directory: string;
let database: SessionRecordDatabase;
const keepers: SessionRecordKeeper[] = [];
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-session-records-"));
  database = { path: join(directory, "states-v1.sqlite"), unusable: "replace" };
});
afterEach(async () => {
  for (const keeper of keepers.splice(0)) keeper.close();
  await rm(directory, { recursive: true, force: true });
});
const keeper = () => {
  const made = keepSessionRecords();
  keepers.push(made);
  return made;
};

const put = (name: string, content: string, changedAt = 1, at = database, waitMs = WAIT_MS) =>
  useSessionRecords(at, { write: true, waitMs }, (records) =>
    records.write({ name, kind: KIND, content, changedAt }),
  );
const read = <T>(run: (records: SessionRecords) => T, at = database) =>
  useSessionRecords(at, { write: false, waitMs: WAIT_MS }, run);
const content = async (name: string) => (await read((records) => records.read(name)))?.content;
/** Takes the whole database away, as a reset of a project does. */
const remove = () =>
  Promise.all(
    ["", "-wal", "-shm"].map((suffix) => rm(`${database.path}${suffix}`, { force: true })),
  );

describe("a use of the session records", () => {
  it("keeps a text by its name for the next use, in a file its owner alone may read", async () => {
    await put("a", "one");
    await put("a", "two", 2);
    expect(await read((records) => records.read("a"))).toEqual({
      name: "a",
      kind: KIND,
      content: "two",
      changedAt: 2,
    });
    expect(await content("b")).toBeUndefined();
    expect(statSync(database.path).mode & 0o777).toBe(0o600);
  });

  it("writes all that one use changed, or nothing", async () => {
    await put("a", "one");
    await expect(
      useSessionRecords(database, { write: true, waitMs: WAIT_MS }, (records) => {
        records.write({ name: "a", kind: KIND, content: "two", changedAt: 2 });
        throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(await content("a")).toBe("one");
  });

  it("finds names by their beginning, literally, and rows by their change", async () => {
    await put("a-1", "x", 3);
    await put("a_2", "x", 2);
    await put("b-1", "x", 1);
    expect(await read((records) => records.names("a-"))).toEqual(["a-1"]);
    expect(await read((records) => records.names("a_"))).toEqual(["a_2"]);
    expect((await read((records) => records.since(2))).map(({ name }) => name)).toEqual([
      "a_2",
      "a-1",
    ]);
  });

  it("drops the least recently changed of one kind, and only past the bound", async () => {
    for (const [index, name] of ["d", "c", "b", "a"].entries()) await put(name, "x", index);
    const bound = (maximum: number) =>
      useSessionRecords(database, { write: true, waitMs: WAIT_MS }, (records) => {
        records.write({ name: "other", kind: "subagent", content: "x", changedAt: 0 });
        records.bound(KIND, { maximum, rest: 2 }, "a");
        return records.names("");
      });
    expect(await bound(4)).toEqual(["a", "b", "c", "d", "other"]);
    expect(await bound(3)).toEqual(["a", "b", "other"]);
  });

  it("keeps the row just written when a clock set back makes it the oldest", async () => {
    for (const [index, name] of ["a", "b", "c"].entries()) await put(name, "x", index);
    const left = await useSessionRecords(database, { write: true, waitMs: WAIT_MS }, (records) => {
      records.bound(KIND, { maximum: 2, rest: 1 }, "a");
      return records.names("");
    });
    expect(left).toEqual(["a"]);
  });
});

describe("a database another process holds", () => {
  const holding = () => {
    const other = new DatabaseSync(database.path);
    other.exec("BEGIN IMMEDIATE");
    return { release: () => other.exec("COMMIT"), close: () => other.close() };
  };

  it("is waited for, and read meanwhile", async () => {
    await put("a", "one");
    const other = holding();
    const waiting = put("a", "two", 2);
    expect(await content("a")).toBe("one");
    // Longer than several tries, which each block for a moment.
    await new Promise((done) => setTimeout(done, 150));
    other.release();
    await waiting;
    expect(await content("a")).toBe("two");
    other.close();
  });

  it("is given up past the wait, with nothing written", async () => {
    await put("a", "one");
    const other = holding();
    await expect(put("a", "two", 2, database, 50)).rejects.toThrow("locked");
    other.release();
    other.close();
    expect(await content("a")).toBe("one");
  });
});

describe("a database that cannot be used", () => {
  const damaged = "no database, and longer than the header of one is: ".repeat(4);
  const spoil = async () => {
    await put("a", "one");
    await remove();
    await writeFile(database.path, damaged);
  };

  it("gives way to an empty one where its state is safe to lose, and stays beside it", async () => {
    await spoil();
    expect(await content("a")).toBeUndefined();
    await put("a", "two");
    expect(await content("a")).toBe("two");
    expect(await readFile(`${database.path}.unusable`, "utf8")).toBe(damaged);
  });

  it("is left as it is, with the failure said at each use, where it is not", async () => {
    await spoil();
    const kept = { ...database, unusable: "refuse" } as const;
    await expect(read((records) => records.read("a"), kept)).rejects.toThrow("not a database");
    await expect(put("a", "two", 2, kept)).rejects.toThrow("not a database");
    expect(await readFile(database.path, "utf8")).toBe(damaged);
  });
});

describe("the databases a serving process holds open", () => {
  it("are opened once, and closed with the process's own end", async () => {
    const served = keeper();
    await withKeptSessionRecords(served, async () => {
      await put("a", "one");
      await put("a", "two", 2);
    });
    // SQLite folds its log into the database and removes it as the last connection closes.
    expect(existsSync(`${database.path}-wal`)).toBe(true);
    served.close();
    expect(existsSync(`${database.path}-wal`)).toBe(false);
    expect(await content("a")).toBe("two");
  });

  it.each(["removed", "replaced"])("are opened anew once the file was %s", async (how) => {
    const served = keeper();
    await withKeptSessionRecords(served, () => put("a", "one"));
    if (how === "replaced") {
      const other = { ...database, path: join(directory, "other.sqlite") };
      await put("b", "other", 1, other);
      await remove();
      await rename(other.path, database.path);
    } else await remove();
    await withKeptSessionRecords(served, () => put("c", "new"));
    // A process of its own sees what the serving one wrote.
    expect(await read((records) => records.names(""))).toEqual(
      how === "replaced" ? ["b", "c"] : ["c"],
    );
  });

  it("are at most eight, the one unused the longest closed first", async () => {
    const served = keeper();
    const paths = Array.from({ length: 9 }, (_, index) => join(directory, `${index}.sqlite`));
    await withKeptSessionRecords(served, async () => {
      for (const path of paths) await put("a", "one", 1, { ...database, path });
    });
    expect(paths.map((path) => existsSync(`${path}-wal`))).toEqual([
      false,
      ...Array.from({ length: 8 }, () => true),
    ]);
  });
});

it("loses no write of processes that start, make the database, and add at once", async () => {
  const [processes, writes] = [4, 15];
  const module = new URL("../dist/session-record-database.js", import.meta.url).href;
  const script = `
    const { useSessionRecords } = await import(${JSON.stringify(module)});
    for (let index = 0; index < ${writes}; index += 1)
      await useSessionRecords(
        { path: ${JSON.stringify(database.path)}, unusable: "refuse" },
        { write: true, waitMs: 20_000 },
        (records) => {
          const count = Number(records.read("count")?.content ?? 0);
          records.write({ name: "count", kind: "session", content: String(count + 1), changedAt: 1 });
        },
      );`;
  const run = promisify(execFile);
  await Promise.all(
    Array.from({ length: processes }, () =>
      run(process.execPath, ["--input-type=module", "-e", script]),
    ),
  );
  expect(await content("count")).toBe(String(processes * writes));
}, 60_000);

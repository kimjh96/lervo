import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import {
  openDecisionComparisonStore,
  type DecisionComparisonStore as Store,
} from "../src/decision-comparison-store.js";

/** Counts the file effects of a restart and stops the process's work right after the chosen one. */
const effects = vi.hoisted(() => ({ done: [] as string[], stopAfter: Infinity }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const effect = (name: string) => {
    effects.done.push(name);
    if (effects.done.length === effects.stopAfter) throw new Error("stopped");
  };
  return {
    ...fs,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      fs.rmSync(...args);
      effect("remove");
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      fs.renameSync(...args);
      effect("rename");
    },
  };
});

const FIRST = new Date("2026-12-24T00:00:00.000Z");
const NEXT = new Date("2026-12-24T00:01:00.000Z");

afterEach(() => {
  effects.done = [];
  effects.stopAfter = Infinity;
});

async function unreadableStore() {
  const root = await mkdtemp(join(tmpdir(), "decision-restart-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, ".lervo/state/decision-comparisons.sqlite");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "not a database ".repeat(300));
  return { root, path };
}

it("says the restart whichever of its steps the process stopped after", async () => {
  const whole = await unreadableStore();
  openDecisionComparisonStore(whole.root, "create", { now: FIRST })!.close();
  const steps = effects.done.length;
  expect(effects.done.at(-1)).toBe("rename");
  for (let stopAfter = 1; stopAfter <= steps; stopAfter += 1) {
    const { root, path } = await unreadableStore();
    effects.done = [];
    effects.stopAfter = stopAfter;
    expect(() => openDecisionComparisonStore(root, "create", { now: FIRST })).toThrow("stopped");
    effects.stopAfter = Infinity;
    const store = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
    // Only the last step puts the next database in place; before it, the restart is done again.
    const at = stopAfter === steps ? FIRST : NEXT;
    expect([stopAfter, store.restartedAt()]).toEqual([stopAfter, at.toISOString()]);
    store.close();
    expect((await readdir(dirname(path))).sort()).toEqual([
      "decision-comparisons.sqlite",
      "decision-comparisons.sqlite.restart-lock",
    ]);
  }
});

it("does not read what the unusable file left beside it, or an unfinished next database", async () => {
  const { root, path } = await unreadableStore();
  for (const suffix of ["-journal", ".restarting", ".restarting-journal"])
    await writeFile(`${path}${suffix}`, "left by a stopped process");
  const store = openDecisionComparisonStore(root, "create", { now: FIRST })!;
  onTestFinished(() => store.close());
  expect(store.restartedAt()).toBe(FIRST.toISOString());
  expect(store.requests()).toEqual([]);
  expect((await readdir(dirname(path))).some((name) => /restarting|-journal/u.test(name))).toBe(
    false,
  );
});

it("does not read the write-ahead log another process still holds for the unusable file", async () => {
  const { root, path } = await unreadableStore();
  await rm(path);
  const holder = new DatabaseSync(path);
  onTestFinished(() => holder.close());
  holder.exec("PRAGMA journal_mode = WAL; CREATE TABLE held(value TEXT)");
  holder.exec("INSERT INTO held VALUES ('a'); PRAGMA wal_checkpoint(TRUNCATE)");
  // The log now holds a page of the table but not the first page, so the file stays unusable.
  holder.exec("UPDATE held SET value = 'b'");
  await writeFile(path, "not a database ".repeat(300));
  const store = openDecisionComparisonStore(root, "create", { now: FIRST })!;
  onTestFinished(() => store.close());
  expect(store.restartedAt()).toBe(FIRST.toISOString());
  expect(store.requests()).toEqual([]);
});

const HEADER_BYTES = 100;
const request = (path: string) => ({
  checkout: "/checkout",
  path,
  blob: "b".repeat(40),
  requestedAt: FIRST.toISOString(),
});

/** A sound store with one request in it, whose bytes from `from` on are then overwritten. */
async function damagedStore(from: (database: DatabaseSync) => { start: number; end?: number }) {
  const root = await mkdtemp(join(tmpdir(), "decision-damaged-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, ".lervo/state/decision-comparisons.sqlite");
  const store = openDecisionComparisonStore(root, "create", { now: FIRST })!;
  store.request(request("docs/lost.md"));
  store.close();
  const database = new DatabaseSync(path);
  const { start, end } = from(database);
  database.close();
  const bytes = await readFile(path);
  await writeFile(path, bytes.fill(0x5a, start, end));
  return { root, path };
}

/** The bytes of the first page of one table. */
function pageOf(table: string) {
  return (database: DatabaseSync) => {
    const { page_size: size } = database.prepare("PRAGMA page_size").get() as { page_size: number };
    const { rootpage: page } = database
      .prepare("SELECT rootpage FROM sqlite_schema WHERE name = ?")
      .get(table) as { rootpage: number };
    return { start: (page - 1) * size, end: page * size };
  };
}

const corrupt = expect.objectContaining({ errcode: 11 });
const thrownBy = (use: () => unknown): unknown => {
  try {
    use();
  } catch (error) {
    return error;
  }
  return null;
};

it("restarts a file with an intact header and damaged pages when it is opened", async () => {
  const { root } = await damagedStore(() => ({ start: HEADER_BYTES }));
  const store = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  onTestFinished(() => store.close());
  expect(store.restartedAt()).toBe(NEXT.toISOString());
  expect(store.requests()).toEqual([]);
});

it.each([
  ["a read", (store: Store) => store.requests()],
  ["a write", (store: Store) => store.request(request("docs/new.md"))],
  ["a transaction", (store: Store) => store.restore("/checkout", [request("docs/new.md")])],
])("fails %s that meets a damaged page, and the next opening says the restart", async (_, use) => {
  const { root } = await damagedStore(pageOf("request"));
  const store = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  expect(store.restartedAt()).toBeNull();
  expect(thrownBy(() => use(store))).toEqual(corrupt);
  // The failed store takes nothing more, not even for a sound page: nobody reads its file now.
  expect(() => store.callsOn("2026-12-24", "requested")).toThrow();
  store.close();
  const next = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  onTestFinished(() => next.close());
  expect(next.restartedAt()).toBe(NEXT.toISOString());
  expect(next.requests()).toEqual([]);
});

it("keeps the file another process started when a second one meets the old damage", async () => {
  const { root } = await damagedStore(pageOf("request"));
  const [first, second] = [FIRST, NEXT].map((now) =>
    openDecisionComparisonStore(root, "existing", { now })!,
  ) as [Store, Store];
  expect(thrownBy(() => first.requests())).toEqual(corrupt);
  const started = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  onTestFinished(() => started.close());
  started.request(request("docs/kept.md"));
  expect(thrownBy(() => second.requests())).toEqual(corrupt);
  const last = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  onTestFinished(() => last.close());
  expect(last.restartedAt()).toBe(FIRST.toISOString());
  expect(last.requests().map(({ path }) => path)).toEqual(["docs/kept.md"]);
});

it("says why a damaged file could not be started again, and the next store starts it", async () => {
  const { root, path } = await damagedStore(pageOf("request"));
  const damaged = await readFile(path);
  const store = openDecisionComparisonStore(root, "existing", { now: FIRST })!;
  effects.stopAfter = effects.done.length + 1;
  expect(thrownBy(() => store.requests())).toMatchObject({
    code: "decision_comparison_restart_failed",
    reason: "stopped",
    message: expect.stringContaining("damaged") as string,
  });
  effects.stopAfter = Infinity;
  expect(await readFile(path)).toEqual(damaged);
  const met = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  expect(thrownBy(() => met.requests())).toEqual(corrupt);
  const next = openDecisionComparisonStore(root, "existing", { now: NEXT })!;
  onTestFinished(() => next.close());
  expect(next.restartedAt()).toBe(NEXT.toISOString());
});

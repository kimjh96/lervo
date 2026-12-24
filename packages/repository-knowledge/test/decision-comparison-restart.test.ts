import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { openDecisionComparisonStore } from "../src/decision-comparison-store.js";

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

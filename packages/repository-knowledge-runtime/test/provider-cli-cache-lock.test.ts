import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { acquireSqliteFileLock } from "@lervo/sqlite-connection";

import {
  isProviderCliCacheHeld,
  withProviderCliCacheLock,
} from "../src/provider-cli-cache-lock.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function cacheDirectory(): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-cli-cache-lock-"));
  roots.push(directory);
  return directory;
}

it("runs nothing while another process holds the lock, and runs once that process is gone", async () => {
  const directory = await cacheDirectory();
  const holder = spawn(process.execPath, [
    "--no-warnings",
    "-e",
    `const { DatabaseSync } = require("node:sqlite");
     const database = new DatabaseSync(${JSON.stringify(resolve(directory, "cache-lock.sqlite"))});
     database.exec("BEGIN IMMEDIATE");
     process.stdout.write("held");
     setInterval(() => {}, 1000);`,
  ]);
  const exited = new Promise((done) => holder.once("exit", done));
  await new Promise((ready) => holder.stdout.once("data", ready));
  const run = vi.fn(async () => {});
  try {
    await expect(withProviderCliCacheLock(directory, run)).rejects.toMatchObject({
      code: "knowledge_capacity_unavailable",
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    holder.kill("SIGKILL");
    await exited;
  }
  await withProviderCliCacheLock(directory, run);
  expect(run).toHaveBeenCalledTimes(1);
});

it("waits as long as it is told for a holder, and then names what refused it", async () => {
  const directory = await cacheDirectory();
  const lock = resolve(directory, "cache-lock.sqlite");
  const run = vi.fn(async () => "resolved");
  const release = await acquireSqliteFileLock(lock);
  const waiting = withProviderCliCacheLock(directory, run, { waitMs: 30_000 });
  await new Promise((done) => setTimeout(done, 60));
  expect(run).not.toHaveBeenCalled();
  release();
  expect(await waiting).toBe("resolved");

  const releaseAgain = await acquireSqliteFileLock(lock);
  try {
    const refused = await withProviderCliCacheLock(directory, run, { waitMs: 60 }).catch(
      (error: unknown) => error,
    );
    expect(isProviderCliCacheHeld(refused)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    releaseAgain();
  }
});

it("gives callers of one process their turns, also after one that failed", async () => {
  const directory = await cacheDirectory();
  const order: string[] = [];
  const turn = (name: string, fails = false) =>
    withProviderCliCacheLock(directory, async () => {
      order.push(`${name} starts`);
      await new Promise((done) => setTimeout(done, 5));
      order.push(`${name} ends`);
      if (fails) throw new Error("a failed turn");
    });
  const turns = await Promise.allSettled([turn("first", true), turn("second"), turn("third")]);
  expect(turns.map((result) => result.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  expect(order).toEqual(
    ["first", "second", "third"].flatMap((name) => [`${name} starts`, `${name} ends`]),
  );
});

it("makes no journal while it is held", async () => {
  const directory = await cacheDirectory();
  const journal = resolve(directory, "cache-lock.sqlite-journal");
  const journals: boolean[] = [];
  for (let turn = 0; turn < 3; turn += 1)
    await withProviderCliCacheLock(directory, async () => {
      journals.push(existsSync(journal));
    });
  expect(journals).toEqual([false, false, false]);
});

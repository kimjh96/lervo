import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readRepositoryFile } from "@lervo/context";
import { afterEach, expect, it } from "vitest";

import {
  capturePersistentRepositorySnapshot,
  defaultRepositorySnapshotPolicy,
  rememberRepositorySnapshotCaches,
  type RepositorySnapshotCacheTemperature,
  type RepositorySnapshotPolicy,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  rememberRepositorySnapshotCaches(8);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function checkout(files: number): Promise<{ root: string; cache: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-temperature-"));
  roots.push(root);
  for (let index = 0; index < files; index += 1)
    await writeFile(resolve(root, `file-${String(index).padStart(2, "0")}.txt`), `${index}\n`);
  return { root, cache: resolve(root, ".lervo/state/cache/snapshot.json") };
}

/** The temperatures one capture reported, and whether it finished. */
async function temperatures(
  root: string,
  cache: string,
  policy: RepositorySnapshotPolicy = defaultRepositorySnapshotPolicy,
  fileReader?: typeof readRepositoryFile,
): Promise<{ heard: RepositorySnapshotCacheTemperature[]; finished: boolean }> {
  const heard: RepositorySnapshotCacheTemperature[] = [];
  const finished = await capturePersistentRepositorySnapshot(root, cache, policy, fileReader, {
    onCacheTemperature: (temperature) => heard.push(temperature),
  }).then(
    () => true,
    () => false,
  );
  return { heard, finished };
}

it("says cold when no cache exists and warm when this process's own cache is reused", async () => {
  const { root, cache } = await checkout(3);
  expect(await temperatures(root, cache)).toEqual({ heard: ["cold"], finished: true });
  expect(await temperatures(root, cache)).toEqual({ heard: ["warm"], finished: true });
});

it("says warm for a cache another process wrote, and cold for one it cannot use", async () => {
  const { root, cache } = await checkout(3);
  // A hook process remembers nothing, so only the file can warm it.
  rememberRepositorySnapshotCaches(0);
  await temperatures(root, cache);
  expect((await temperatures(root, cache)).heard).toEqual(["warm"]);
  // A cache written with other exclusions has another key, so nothing in it is reused.
  const otherPolicy = {
    ...defaultRepositorySnapshotPolicy,
    excludedPaths: [...defaultRepositorySnapshotPolicy.excludedPaths, "file-00.txt"],
  };
  expect((await temperatures(root, cache, otherPolicy)).heard).toEqual(["cold"]);
  await writeFile(cache, "{not json");
  expect((await temperatures(root, cache)).heard).toEqual(["cold"]);
});

it("says how a capture started even when it then runs out of time", async () => {
  const { root, cache } = await checkout(20);
  rememberRepositorySnapshotCaches(0);
  // One read at a time, each taking 50 ms, so a 300 ms deadline hashes only part of 20 files.
  let queue: Promise<unknown> = Promise.resolve();
  const slowRead: typeof readRepositoryFile = (base, path, maximum) => {
    const read = queue.then(async () => {
      await new Promise((done) => setTimeout(done, 50));
      return readRepositoryFile(base, path, maximum);
    });
    queue = read.catch(() => undefined);
    return read;
  };
  const timed = () => ({ ...defaultRepositorySnapshotPolicy, deadlineMs: performance.now() + 300 });
  expect(await temperatures(root, cache, timed(), slowRead)).toEqual({
    heard: ["cold"],
    finished: false,
  });
  // The hashes the first capture kept make the next one warm, though it may still run out.
  expect((await temperatures(root, cache, timed(), slowRead)).heard).toEqual(["warm"]);
  // A capture whose deadline passed before it looked at any cache says nothing.
  expect(
    await temperatures(root, cache, {
      ...defaultRepositorySnapshotPolicy,
      deadlineMs: performance.now() - 1,
    }),
  ).toEqual({ heard: [], finished: false });
});

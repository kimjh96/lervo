import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

const listing = vi.hoisted(() => ({
  directories: [] as string[],
  onRead: undefined as ((directory: string) => void) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = (async (...args: Parameters<typeof actual.readdir>) => {
    const directory = String(args[0]);
    listing.directories.push(directory);
    listing.onRead?.(directory);
    return actual.readdir(...args);
  }) as typeof actual.readdir;
  return { ...actual, readdir, default: { ...actual, readdir } };
});

const { inventoryKnowledgeArtifactPaths } = await import("../src/artifact-paths.js");
const { loadStoredConcepts } = await import("../src/store-reader.js");

const roots: string[] = [];
afterEach(async () => {
  listing.directories.length = 0;
  listing.onRead = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A registry of three shard directories, one concept in each. */
async function registry(directory: string): Promise<{ root: string; absolute: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-artifact-abort-"));
  roots.push(root);
  const absolute = resolve(root, directory);
  for (const shard of ["aa", "bb", "cc"]) {
    await mkdir(resolve(absolute, shard), { recursive: true });
    await writeFile(
      resolve(absolute, shard, `concept_${shard.repeat(12)}.yaml`),
      "schemaVersion: 1\n",
    );
  }
  listing.directories.length = 0;
  return { root, absolute };
}

/** Gives up as a passed deadline does, right after the listing reads its first shard. */
function abortAfterFirstShard(absolute: string): AbortController {
  const controller = new AbortController();
  listing.onRead = (directory) => {
    if (directory === resolve(absolute, "aa")) controller.abort();
  };
  return controller;
}

it("lists no directory once the caller has already given up", async () => {
  const directory = ".lervo/knowledge/concepts";
  const { root } = await registry(directory);
  await expect(
    inventoryKnowledgeArtifactPaths({
      root,
      directory,
      extension: "yaml",
      maximumFiles: 10,
      signal: AbortSignal.abort(),
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(listing.directories).toEqual([]);
});

// A registry holds up to 256 shard directories read one after another; a query that gave up
// must not list the rest of them (pli_3d6ec458).
it("reads no further shard directory once the signal aborts", async () => {
  const directory = ".lervo/knowledge/concepts";
  const { root, absolute } = await registry(directory);
  const controller = abortAfterFirstShard(absolute);
  await expect(
    inventoryKnowledgeArtifactPaths({
      root,
      directory,
      extension: "yaml",
      maximumFiles: 10,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(listing.directories).toEqual([absolute, resolve(absolute, "aa")]);
});

it("hands the concept read's signal to its listing", async () => {
  const { root, absolute } = await registry(lervoRelativePaths.knowledgeStructuralConcepts);
  const controller = abortAfterFirstShard(absolute);
  await expect(loadStoredConcepts(root, undefined, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(listing.directories.filter((path) => path.startsWith(absolute))).toEqual([
    absolute,
    resolve(absolute, "aa"),
  ]);
});

import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { OwnerOnlyFileSystemCas } from "../src/index.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-owner-only-mode-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** The store's folders and the one object, as paths. */
const pathsOf = (uri: string) => {
  const hash = uri.slice("lervo-cas://sha256/".length);
  const prefix = resolve(root, "sha256", hash.slice(0, 2));
  return [
    root,
    resolve(root, "sha256"),
    resolve(root, ".tmp"),
    prefix,
    resolve(prefix, hash.slice(2)),
  ];
};
const changeTimes = (paths: string[]) =>
  Promise.all(paths.map(async (path) => (await stat(path, { bigint: true })).ctimeNs));

it("changes nothing when the store is the owner's alone and holds the content", async () => {
  const { uri } = await (await OwnerOnlyFileSystemCas.open(root)).put("private");
  const before = await changeTimes(pathsOf(uri));
  await (await OwnerOnlyFileSystemCas.open(root)).put("private");
  expect(await changeTimes(pathsOf(uri))).toEqual(before);
});

it("takes the store and the object from everyone else", async () => {
  const { uri } = await (await OwnerOnlyFileSystemCas.open(root)).put("private");
  for (const path of pathsOf(uri)) await chmod(path, 0o755);
  await (await OwnerOnlyFileSystemCas.open(root)).put("private");
  const modes = await Promise.all(
    pathsOf(uri).map(async (path) => (await stat(path)).mode & 0o777),
  );
  expect(modes).toEqual([0o700, 0o700, 0o700, 0o700, 0o600]);
});

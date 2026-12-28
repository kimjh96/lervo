import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { moveAside, placeIfFree } from "../src/file-placement.js";
import { createGuardedFileSwap } from "../src/guarded-file-swap.js";
import { sha256 } from "../src/integrity.js";

type Operation = "link" | "unlink" | "rename";

const disk = vi.hoisted(() => ({
  /** The operation that reports a failure, and whether it does its work first. */
  fault: null as { operation: string; code: string; done: boolean } | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const faulty =
    (operation: Operation, run: (...paths: [string, string]) => Promise<void>) =>
    async (...paths: [string, string]) => {
      const { fault } = disk;
      if (fault?.operation !== operation) return run(...paths);
      if (fault.done) await run(...paths);
      throw Object.assign(new Error(`${fault.code}: ${operation}`), { code: fault.code });
    };
  return {
    ...real,
    link: faulty("link", real.link),
    unlink: faulty("unlink", real.unlink),
    rename: faulty("rename", real.rename),
  };
});

const OLD = "old page\n";
const NEW = "new page\n";

let root: string;
let page: string;
let staged: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-file-placement-"));
  page = resolve(root, "page.md");
  staged = resolve(root, "new/page.md");
  await mkdir(resolve(root, "new"));
  await writeFile(staged, NEW);
});
afterEach(async () => {
  disk.fault = null;
  await rm(root, { recursive: true, force: true });
});

const at = (path: string) => readFile(path, "utf8");

describe.each(["EPERM", "EIO", "EACCES"])("a new page whose old name stays with %s", (code) => {
  beforeEach(() => {
    disk.fault = { operation: "unlink", code, done: false };
  });

  it("is in its place", async () => {
    expect(await placeIfFree(staged, page)).toBe(true);
    expect(await at(page)).toBe(NEW);
  });

  it("is taken out by an undo, which brings the old page back", async () => {
    await writeFile(page, OLD);
    const files = createGuardedFileSwap(resolve(root, "aside"));
    await files.swap({
      path: "page.md",
      target: page,
      expectedHash: sha256(OLD),
      next: { staged, hash: sha256(NEW) },
    });
    await files.undo();
    disk.fault = null;
    expect(await files.discardTaken()).toEqual([]);
    expect(await at(page)).toBe(OLD);
  });
});

it.each(["EIO", "EEXIST"])("knows a link that was made though the disk said %s", async (code) => {
  disk.fault = { operation: "link", code, done: true };
  expect(await placeIfFree(staged, page)).toBe(true);
  expect(await at(page)).toBe(NEW);
  expect(await readdir(resolve(root, "new"))).toEqual([]);
});

it("leaves another file that has the place, and keeps its own", async () => {
  await writeFile(page, OLD);
  expect(await placeIfFree(staged, page)).toBe(false);
  expect(await at(page)).toBe(OLD);
  expect(await at(staged)).toBe(NEW);
});

it("tells a link the disk refused, and places nothing", async () => {
  disk.fault = { operation: "link", code: "EIO", done: false };
  await expect(placeIfFree(staged, page)).rejects.toMatchObject({ code: "EIO" });
  await expect(at(page)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await at(staged)).toBe(NEW);
});

it.each(["EIO", "ENOENT"])("knows a move that was made though the disk said %s", async (code) => {
  disk.fault = { operation: "rename", code, done: true };
  expect(await moveAside(staged, page)).toBe(true);
  expect(await at(page)).toBe(NEW);
});

it("tells a move the disk refused, and leaves the file", async () => {
  disk.fault = { operation: "rename", code: "EIO", done: false };
  await expect(moveAside(staged, page)).rejects.toMatchObject({ code: "EIO" });
  expect(await at(staged)).toBe(NEW);
});

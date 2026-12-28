import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { moveAside, placeIfFree } from "../src/file-placement.js";
import { createGuardedFileSwap } from "../src/guarded-file-swap.js";
import { sha256 } from "../src/integrity.js";

type Operation = "link" | "unlink" | "rename";

const disk = vi.hoisted(() => ({
  /** Whether the disk has no hard links, so that Lervo moves files into place. */
  noLinks: false,
  /** The operation that reports a failure, and whether it does its work first. */
  fault: null as {
    operation: string;
    code: string;
    done: boolean;
    thenUnread?: true;
    from?: string;
  } | null,
  /** Whether a look at a path fails, as it does after a fault with `thenUnread`. */
  unread: false,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const faulty =
    (operation: Operation, run: (...paths: [string, string]) => Promise<void>) =>
    async (...paths: [string, string]) => {
      const { fault } = disk;
      if (operation === "link" && disk.noLinks)
        throw Object.assign(new Error("EPERM: link"), { code: "EPERM" });
      if (fault?.operation !== operation || (fault.from ?? paths[0]) !== paths[0])
        return run(...paths);
      if (fault.done) await run(...paths);
      disk.unread = fault.thenUnread === true;
      throw Object.assign(new Error(`${fault.code}: ${operation}`), { code: fault.code });
    };
  return {
    ...real,
    lstat: async (path: string) => {
      if (disk.unread) throw Object.assign(new Error("EACCES: lstat"), { code: "EACCES" });
      return real.lstat(path);
    },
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
  Object.assign(disk, { fault: null, unread: false, noLinks: false });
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

// Without a look at the disk nobody knows what the call did, so neither answer may be given.
it.each(["EIO", "ENOENT"])(
  "does not say what a move did when it cannot look, after %s",
  async (code) => {
    disk.fault = { operation: "rename", code, done: false, thenUnread: true };
    await expect(moveAside(staged, page)).rejects.toMatchObject({
      code: "EACCES",
      cause: { code },
    });
  },
);

it.each(["EIO", "EEXIST", "EPERM"])(
  "does not say what a link did when it cannot look, after %s",
  async (code) => {
    disk.fault = { operation: "link", code, done: true, thenUnread: true };
    await expect(placeIfFree(staged, page)).rejects.toMatchObject({
      code: "EACCES",
      cause: { code },
    });
  },
);

describe.each(["link", "rename"] as const)("a page placed by a %s nobody could check", (how) => {
  it.each([OLD, null])("is undone, over %j", async (before) => {
    const files = createGuardedFileSwap(resolve(root, "aside"));
    if (before !== null) await writeFile(page, before);
    disk.noLinks = how === "rename";
    disk.fault = { operation: how, code: "EIO", done: true, thenUnread: true, from: staged };
    const swap = files.swap({
      path: "page.md",
      target: page,
      expectedHash: before === null ? null : sha256(before),
      next: { staged, hash: sha256(NEW) },
    });
    await expect(swap).rejects.toMatchObject({ code: "EACCES" });
    Object.assign(disk, { fault: null, unread: false });
    expect(await at(page)).toBe(NEW);

    await files.undo();
    expect(await files.discardTaken()).toEqual([]);
    expect(await at(page).catch(() => null)).toBe(before);
  });
});

it.each([true, false])(
  "leaves another process's same page when its own was not placed, without links: %s",
  async (noLinks) => {
    const files = createGuardedFileSwap(resolve(root, "aside"));
    disk.noLinks = noLinks;
    await writeFile(page, NEW);
    const swap = files.swap({
      path: "page.md",
      target: page,
      expectedHash: null,
      next: { staged, hash: sha256(NEW) },
    });
    await expect(swap).rejects.toMatchObject({ code: "knowledge_plan_stale" });
    await files.undo();
    expect(await at(page)).toBe(NEW);
  },
);

describe.each([true, false])("a page whose move away nobody could check, moved: %s", (done) => {
  it.each(["replaced", "deleted"])("stands in its place after an undo, to be %s", async (plan) => {
    const files = createGuardedFileSwap(resolve(root, "aside"));
    await writeFile(page, OLD);
    disk.fault = { operation: "rename", code: "EIO", done, thenUnread: true, from: page };
    const swap = files.swap({
      path: "page.md",
      target: page,
      expectedHash: sha256(OLD),
      next: plan === "replaced" ? { staged, hash: sha256(NEW) } : null,
    });
    await expect(swap).rejects.toMatchObject({ code: "EACCES" });
    Object.assign(disk, { fault: null, unread: false });

    await files.undo();
    expect(await files.discardTaken()).toEqual([]);
    expect(await at(page)).toBe(OLD);
  });
});

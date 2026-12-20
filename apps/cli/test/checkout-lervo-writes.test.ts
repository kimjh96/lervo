import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CHECKOUT_LERVO_PREVIOUS, replaceInRepository } from "../src/checkout-lervo-writes.js";

/**
 * A write by another Lervo command in the main checkout, armed to land just after the sync moves
 * the file it names aside and before the sync links the worktree's bytes in its place.
 */
const gap: { path: string | null; text: string } = { path: null, text: "" };
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await actual.rename(...args);
      if (gap.path !== null && args[0] === gap.path) {
        const path = gap.path;
        gap.path = null;
        await actual.writeFile(path, gap.text);
      }
    },
  };
});

const PATH = ".lervo/roles/x.json";
const roots: string[] = [];

afterEach(async () => {
  gap.path = null;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A main checkout and a worktree; each holds `x.json` with the given text, or none for null. */
async function checkouts(
  main: string | null,
  ours: string | null,
): Promise<{ repository: string; workspace: string; target: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-checkout-writes-"));
  roots.push(root);
  const repository = resolve(root, "main");
  const workspace = resolve(root, "a");
  for (const [checkout, text] of [
    [repository, main],
    [workspace, ours],
  ] as const) {
    await mkdir(resolve(checkout, ".lervo/roles"), { recursive: true });
    if (text !== null) await writeFile(resolve(checkout, PATH), text);
  }
  return { repository, workspace, target: resolve(repository, PATH) };
}

async function textAt(path: string): Promise<string | null> {
  return readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function kept(repository: string): Promise<string | null> {
  return textAt(resolve(repository, CHECKOUT_LERVO_PREVIOUS, "roles/x.json"));
}

async function staged(repository: string): Promise<string[]> {
  return readdir(resolve(repository, ".lervo/state/checkout-lervo/staging"));
}

describe("replaceInRepository: a main-checkout write the sync did not compare (pli_e08b1670)", () => {
  it("replaces the compared bytes and keeps them under previous/", async () => {
    const { repository, workspace, target } = await checkouts("x0\n", "from-a\n");

    await expect(
      replaceInRepository(repository, workspace, PATH, digest("x0\n"), "from-a\n"),
    ).resolves.toBe(true);

    expect(await textAt(target)).toBe("from-a\n");
    expect(await kept(repository)).toBe("x0\n");
    expect(await staged(repository)).toEqual([]);
  });

  it("puts back a file a writer changed before a removal, as a conflict", async () => {
    const { repository, workspace, target } = await checkouts("from-main-writer\n", null);

    await expect(
      replaceInRepository(repository, workspace, PATH, digest("x0\n"), null),
    ).resolves.toBe(false);

    expect(await textAt(target)).toBe("from-main-writer\n");
    expect(await kept(repository)).toBeNull();
    expect(await staged(repository)).toEqual([]);
  });

  it("writes nothing when a writer removed the file it would replace, as a conflict", async () => {
    const { repository, workspace, target } = await checkouts(null, "from-a\n");

    await expect(
      replaceInRepository(repository, workspace, PATH, digest("x0\n"), "from-a\n"),
    ).resolves.toBe(false);

    expect(await textAt(target)).toBeNull();
    expect(await kept(repository)).toBeNull();
    expect(await staged(repository)).toEqual([]);
  });

  it("keeps a file a writer added where the worktree adds one, as a conflict", async () => {
    const { repository, workspace, target } = await checkouts("from-main-writer\n", "from-a\n");

    await expect(replaceInRepository(repository, workspace, PATH, null, "from-a\n")).resolves.toBe(
      false,
    );

    expect(await textAt(target)).toBe("from-main-writer\n");
    expect(await kept(repository)).toBeNull();
    expect(await staged(repository)).toEqual([]);
  });

  it("keeps a write between the move and the link in place, and the compared bytes under previous/", async () => {
    const { repository, workspace, target } = await checkouts("x0\n", "from-a\n");
    Object.assign(gap, { path: target, text: "from-main-writer\n" });

    await expect(
      replaceInRepository(repository, workspace, PATH, digest("x0\n"), "from-a\n"),
    ).resolves.toBe(false);

    expect(gap.path).toBeNull();
    expect(await textAt(target)).toBe("from-main-writer\n");
    expect(await kept(repository)).toBe("x0\n");
    expect(await staged(repository)).toEqual([]);
  });
});

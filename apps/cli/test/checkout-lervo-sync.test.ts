import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { withPrivateFileLock } from "../src/private-file-lock.js";
import {
  CHECKOUT_LERVO_SYNC_LOCK,
  readCheckoutLervoRecord,
  syncCheckoutLervo,
  writeCheckoutLervoRecord,
} from "../src/checkout-lervo-sync.js";
import { keepCheckoutLervoLocal } from "../src/workspace-local-lervo.js";

/**
 * A write by another Lervo command in the main checkout, which takes no sync lock, armed to land
 * just after a sync has read the file it names, before the sync writes it (pli_e08b1670).
 */
const writer: { path: string | null; text: string } = { path: null, text: "" };
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const bytes = await actual.readFile(...args);
      if (writer.path !== null && args[0] === writer.path) {
        const path = writer.path;
        writer.path = null;
        await actual.writeFile(path, writer.text);
      }
      return bytes;
    },
  };
});

const run = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function git(cwd: string, ...args: string[]): Promise<void> {
  await run("git", args, { cwd });
}

/**
 * A main checkout whose `.lervo/` Git does not track, and two worktrees that carry a copy. With
 * `local`, the main checkout has no `.lervo/.gitignore` and holds these files of its own first.
 */
async function project(
  local?: Record<string, string>,
): Promise<{ main: string; a: string; b: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-checkout-sync-"));
  roots.push(root);
  const main = resolve(root, "main");
  await mkdir(resolve(main, ".lervo/roles"), { recursive: true });
  await git(main, "init", "--initial-branch", "main");
  await git(main, "config", "user.email", "lervo-test@example.invalid");
  await git(main, "config", "user.name", "Lervo Test");
  await writeFile(resolve(main, "README.md"), "app\n");
  await git(main, "add", "README.md");
  await git(main, "commit", "-m", "init");
  if (local === undefined) await writeFile(resolve(main, ".lervo/.gitignore"), "state/\n");
  for (const [path, text] of Object.entries(local ?? {})) {
    await mkdir(resolve(main, path, ".."), { recursive: true });
    await writeFile(resolve(main, path), text);
  }
  await writeFile(resolve(main, ".lervo/project.yaml"), "name: app\n");
  await writeFile(resolve(main, ".lervo/roles/x.json"), "x0\n");
  const a = resolve(root, "a");
  const b = resolve(root, "b");
  await git(main, "worktree", "add", "-b", "a", a);
  await git(main, "worktree", "add", "-b", "b", b);
  await keepCheckoutLervoLocal(main, a);
  await keepCheckoutLervoLocal(main, b);
  return { main, a, b };
}

const x = (checkout: string) => resolve(checkout, ".lervo/roles/x.json");
const kept = (main: string) => resolve(main, ".lervo/state/checkout-lervo/previous/roles/x.json");

describe("syncCheckoutLervo across worktrees (review of #1902)", () => {
  it("writes nothing while another sync of the same main checkout holds it", async () => {
    const { main, a } = await project();
    await writeFile(x(a), "from-a\n");
    let synced: Promise<unknown> | undefined;
    await withPrivateFileLock(resolve(main, CHECKOUT_LERVO_SYNC_LOCK), async () => {
      synced = syncCheckoutLervo(main, a);
      await delay(300);
      expect(await readFile(x(main), "utf8")).toBe("x0\n");
    });
    await expect(synced).resolves.toMatchObject({ toRepository: [".lervo/roles/x.json"] });
    expect(await readFile(x(main), "utf8")).toBe("from-a\n");
    expect(await readFile(kept(main), "utf8")).toBe("x0\n");
  });

  it("never loses one worktree's change when two worktrees sync at once", async () => {
    for (let trial = 0; trial < 6; trial += 1) {
      const { main, a, b } = await project();
      await writeFile(x(a), "from-a\n");
      await writeFile(x(b), "from-b\n");
      const first = await Promise.all([syncCheckoutLervo(main, a), syncCheckoutLervo(main, b)]);
      const second = await Promise.all([syncCheckoutLervo(main, a), syncCheckoutLervo(main, b)]);
      // One worktree's change reaches the main checkout; the other is a conflict, not overwritten.
      const shared = first.filter((sync) => sync.toRepository.length === 1);
      expect(shared, `trial ${trial}`).toHaveLength(1);
      const [winner, loser] = shared[0] === first[0] ? [a, b] : [b, a];
      const conflicted = [...first, ...second].filter((sync) => sync.conflicts.length > 0);
      expect(conflicted.length, `trial ${trial}`).toBeGreaterThan(0);
      expect(await readFile(x(main), "utf8")).toBe(await readFile(x(winner), "utf8"));
      expect(await readFile(x(loser), "utf8")).not.toBe(await readFile(x(main), "utf8"));
      // The main checkout's earlier bytes are kept whole.
      expect(await readFile(kept(main), "utf8")).toBe("x0\n");
      // Nothing staged is left behind in either checkout.
      for (const checkout of [main, a, b])
        expect(
          await readdir(resolve(checkout, ".lervo/state/checkout-lervo/staging")).catch(() => []),
        ).toEqual([]);
    }
  });

  it("replaces a file whole, so a reader that opened it keeps the earlier bytes", async () => {
    const { main, a } = await project();
    await writeFile(x(a), "from-a\n");
    const reader = await open(x(main), "r");
    try {
      await syncCheckoutLervo(main, a);
      expect(await readFile(x(main), "utf8")).toBe("from-a\n");
      // Written in place, the open file would read the new bytes, or a part of them.
      expect(await reader.readFile("utf8")).toBe("x0\n");
    } finally {
      await reader.close();
    }
  });

  it("shares no file of a checkout's own when the main checkout has no .lervo/.gitignore", async () => {
    const own = {
      ".lervo/state/sync.lock": "lock\n",
      ".lervo/data/events.sqlite": "events\n",
      ".lervo/knowledge/convergence-delegation.json": "{}\n",
    };
    const { main, a } = await project(own);
    // Each worktree's start synced; its own state and a later sync's lock stay its own.
    await writeFile(resolve(a, ".lervo/state/mine.json"), "a\n");
    await writeFile(x(a), "from-a\n");
    const sync = await syncCheckoutLervo(main, a);
    expect(sync).toMatchObject({ toCheckout: [], toRepository: [".lervo/roles/x.json"] });
    for (const path of Object.keys(own))
      await expect(readFile(resolve(a, path), "utf8")).rejects.toThrow();
    await expect(readFile(resolve(main, ".lervo/state/mine.json"), "utf8")).rejects.toThrow();
    expect(await readFile(resolve(a, ".lervo/project.yaml"), "utf8")).toBe("name: app\n");
  });

  it("shares no checkout's own file that an earlier sync recorded and copied", async () => {
    const own = {
      ".lervo/data/events.sqlite": "main-events\n",
      ".lervo/knowledge/convergence-delegation.json": "main-delegation\n",
    };
    const { main, a } = await project(own);
    // A sync before checkout-local files were left out copied each and recorded the main bytes.
    const record = await readCheckoutLervoRecord(a);
    const files = { ...record!.files };
    for (const [path, text] of Object.entries(own)) {
      files[path] = createHash("sha256").update(text).digest("hex");
      await mkdir(resolve(a, path, ".."), { recursive: true });
      await writeFile(resolve(a, path), `leaked-${text}`);
    }
    await writeCheckoutLervoRecord(a, { ...record!, files });
    // Each side changed its own copy since; the main checkout matches the record, so a sync that
    // still shared these paths would write the worktree's bytes over the main checkout's. A
    // checkout's own directory is not even read.
    await chmod(resolve(a, ".lervo/data"), 0o000);
    const sync = await syncCheckoutLervo(main, a).finally(() =>
      chmod(resolve(a, ".lervo/data"), 0o755),
    );
    expect(sync).toMatchObject({ toCheckout: [], toRepository: [], conflicts: [] });
    for (const [path, text] of Object.entries(own)) {
      expect(await readFile(resolve(main, path), "utf8")).toBe(text);
      expect(await readFile(resolve(a, path), "utf8")).toBe(`leaked-${text}`);
    }
    const after = await readCheckoutLervoRecord(a);
    for (const path of Object.keys(own)) expect(after!.files).not.toHaveProperty([path]);
  });

  it("keeps a write the main checkout made after the sync read it, as a conflict (pli_e08b1670)", async () => {
    const { main, a } = await project();
    await writeFile(x(a), "from-a\n");
    Object.assign(writer, { path: x(main), text: "from-main-writer\n" });
    const sync = await syncCheckoutLervo(main, a);
    expect(writer.path).toBeNull();
    expect(sync).toMatchObject({ toRepository: [], conflicts: [".lervo/roles/x.json"] });
    expect(await readFile(x(main), "utf8")).toBe("from-main-writer\n");
    expect(await readFile(x(a), "utf8")).toBe("from-a\n");
    await expect(readFile(kept(main), "utf8")).rejects.toThrow();
    // Nothing the sync staged is left behind.
    expect(await readdir(resolve(main, ".lervo/state/checkout-lervo/staging"))).toEqual([]);
  });
});

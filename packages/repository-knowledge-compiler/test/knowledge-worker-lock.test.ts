import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqliteDatabase } from "@lervo/sqlite-connection";
import { acquireKnowledgeWorkerLock } from "../src/knowledge-worker-lock.js";

/**
 * `dies` stops the lock's own write, as a process that dies there would. `appears` runs just before
 * the lock appears. No hard link can be made, as on an exFAT disk.
 */
const disk = vi.hoisted(() => ({ dies: false, appears: () => {} }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (disk.dies) throw new Error("died before the write");
      actual.writeFileSync(...args);
    },
    linkSync: () => {
      throw Object.assign(new Error("operation not supported on socket, link"), {
        code: "ENOTSUP",
      });
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      disk.appears();
      actual.renameSync(...args);
    },
  };
});

/** The release of a lock this call took, or null for one it found held. */
async function acquire(root: string): Promise<(() => Promise<void>) | null> {
  const lock = await acquireKnowledgeWorkerLock(root, "knowledge_cycle");
  return "release" in lock ? lock.release : null;
}

it("tells whoever finds it held which process holds it and for what work", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
  try {
    const held = await acquireKnowledgeWorkerLock(root, "continuity");
    expect(await acquireKnowledgeWorkerLock(root, "knowledge_cycle")).toEqual({
      heldBy: { pid: process.pid, work: "continuity" },
    });
    await (held as { release: () => Promise<void> }).release();
    const path = resolve(root, ".lervo/state/knowledge-worker.lock");
    // An older version names no work, a later one may name work this one does not know, and an
    // empty lock names nobody yet.
    for (const [content, pid] of [
      [`${process.pid}\ntoken\n`, process.pid],
      [`${process.pid}\ntoken\nwork of a later version\n`, process.pid],
      ["", null],
    ] as const) {
      await writeFile(path, content);
      expect(await acquireKnowledgeWorkerLock(root, "knowledge_cycle")).toEqual({
        heldBy: { pid, work: null },
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("admits one owner and releases only its exact token across replacement and repeated release", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
  try {
    const first = await acquire(root);
    expect(first).not.toBeNull();
    expect(await acquire(root)).toBeNull();
    const path = resolve(root, ".lervo/state/knowledge-worker.lock");
    const replacement = `${process.pid}\nreplacement-token\n`;
    await writeFile(path, replacement);
    await first!();
    await first!();
    expect(await readFile(path, "utf8")).toBe(replacement);
    expect(await acquire(root)).toBeNull();
    await rm(path);
    const next = await acquire(root);
    expect(next).not.toBeNull();
    await next!();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reclaims a dead legacy owner under serialization but preserves a live legacy PID lock", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
  try {
    await mkdir(resolve(root, ".lervo/state"), { recursive: true });
    const path = resolve(root, ".lervo/state/knowledge-worker.lock");
    await writeFile(path, `${process.pid}\n`);
    expect(await acquire(root)).toBeNull();
    await writeFile(path, "2147483647\n");
    const attempts = await Promise.all([acquire(root), acquire(root)]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    await attempts.find(Boolean)!();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("makes the lock, whole and on a disk without hard links, while no other worker can", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
  const state = resolve(root, ".lervo/state");
  const seen: string[] = [];
  disk.appears = () => {
    seen.push(...readdirSync(state).filter((name) => name === "knowledge-worker.lock"));
    const other = openSqliteDatabase(resolve(state, "knowledge-worker-lock.sqlite"), {
      busyTimeoutMs: 1,
    });
    try {
      other.exec("BEGIN IMMEDIATE");
      seen.push("another worker came in");
    } catch (error) {
      seen.push((error as Error).message);
    } finally {
      other.close();
    }
  };
  try {
    const release = await acquire(root);
    expect(seen).toEqual(["database is locked"]);
    expect((await readdir(state)).sort()).toEqual([
      "knowledge-worker-lock.sqlite",
      "knowledge-worker.lock",
    ]);
    expect(await readFile(resolve(state, "knowledge-worker.lock"), "utf8")).toMatch(
      new RegExp(`^${process.pid}\\n[0-9a-f-]{36}\\nknowledge_cycle\\n$`, "u"),
    );
    expect(await acquire(root)).toBeNull();
    await release!();
  } finally {
    disk.appears = () => {};
    await rm(root, { recursive: true, force: true });
  }
});

describe("a lock that names no owner", () => {
  let root: string;
  let path: string;
  const leave = async (content: string, ageSeconds: number) => {
    await writeFile(path, content);
    const at = Date.now() / 1000 - ageSeconds;
    await utimes(path, at, at);
  };
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
    path = resolve(root, ".lervo/state/knowledge-worker.lock");
    await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  });
  afterEach(async () => {
    disk.dies = false;
    await rm(root, { recursive: true, force: true });
  });

  it("takes back an empty lock whose maker died before it wrote its name", async () => {
    await leave("", 60);
    const attempts = await Promise.all([acquire(root), acquire(root)]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await readFile(path, "utf8")).toMatch(new RegExp(`^${process.pid}\\n`, "u"));
    await attempts.find(Boolean)!();
    expect(await readdir(resolve(root, ".lervo/state"))).toEqual(["knowledge-worker-lock.sqlite"]);
  });

  it("leaves an empty lock alone while its maker may still write", async () => {
    await leave("", 0);
    expect(await acquire(root)).toBeNull();
    expect(await readFile(path, "utf8")).toBe("");
  });

  it("refuses other content, and keeps a live owner's lock however old it is", async () => {
    await leave("not a process\n", 60);
    await expect(acquire(root)).rejects.toThrow("owner is invalid");
    expect(await readFile(path, "utf8")).toBe("not a process\n");
    await leave(`${process.pid}\n`, 86_400);
    expect(await acquire(root)).toBeNull();
  });

  it("never shows a lock without its owner, and the next turn takes it", async () => {
    disk.dies = true;
    await expect(acquire(root)).rejects.toThrow("died before the write");
    expect(await readdir(resolve(root, ".lervo/state"))).toEqual(["knowledge-worker-lock.sqlite"]);
    disk.dies = false;
    await writeFile(`${path}.draft`, "a longer draft that a killed worker left behind\n");
    const release = await acquire(root);
    expect(release).not.toBeNull();
    await release!();
  });
});

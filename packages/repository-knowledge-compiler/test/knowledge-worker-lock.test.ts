import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireKnowledgeWorkerLock } from "../src/knowledge-worker-lock.js";

/** Stops the lock's own write, as a process that dies there would. */
const disk = vi.hoisted(() => ({ dies: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (disk.dies) throw new Error("died before the write");
      actual.writeFileSync(...args);
    },
  };
});

it("admits one owner and releases only its exact token across replacement and repeated release", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-worker-lock-"));
  try {
    const first = await acquireKnowledgeWorkerLock(root);
    expect(first).not.toBeNull();
    expect(await acquireKnowledgeWorkerLock(root)).toBeNull();
    const path = resolve(root, ".lervo/state/knowledge-worker.lock");
    const replacement = `${process.pid}\nreplacement-token\n`;
    await writeFile(path, replacement);
    await first!();
    await first!();
    expect(await readFile(path, "utf8")).toBe(replacement);
    expect(await acquireKnowledgeWorkerLock(root)).toBeNull();
    await rm(path);
    const next = await acquireKnowledgeWorkerLock(root);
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
    expect(await acquireKnowledgeWorkerLock(root)).toBeNull();
    await writeFile(path, "2147483647\n");
    const attempts = await Promise.all([
      acquireKnowledgeWorkerLock(root),
      acquireKnowledgeWorkerLock(root),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    await attempts.find(Boolean)!();
  } finally {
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
    const attempts = await Promise.all([
      acquireKnowledgeWorkerLock(root),
      acquireKnowledgeWorkerLock(root),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await readFile(path, "utf8")).toMatch(new RegExp(`^${process.pid}\\n`, "u"));
    await attempts.find(Boolean)!();
    expect(await readdir(resolve(root, ".lervo/state"))).toEqual(["knowledge-worker-lock.sqlite"]);
  });

  it("leaves an empty lock alone while its maker may still write", async () => {
    await leave("", 0);
    expect(await acquireKnowledgeWorkerLock(root)).toBeNull();
    expect(await readFile(path, "utf8")).toBe("");
  });

  it("refuses other content, and keeps a live owner's lock however old it is", async () => {
    await leave("not a process\n", 60);
    await expect(acquireKnowledgeWorkerLock(root)).rejects.toThrow("owner is invalid");
    expect(await readFile(path, "utf8")).toBe("not a process\n");
    await leave(`${process.pid}\n`, 86_400);
    expect(await acquireKnowledgeWorkerLock(root)).toBeNull();
  });

  it("never shows a lock without its owner, and the next turn takes it", async () => {
    disk.dies = true;
    await expect(acquireKnowledgeWorkerLock(root)).rejects.toThrow("died before the write");
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    disk.dies = false;
    const release = await acquireKnowledgeWorkerLock(root);
    expect(release).not.toBeNull();
    await release!();
  });
});

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  knowledgeRuleSetDigest,
  observeProcessCost,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_MEMORY_STATE_ROOT, baseRef } from "../src/agent-memory-git.js";
import { heldPathReader, keptNeverHeld } from "../src/agent-memory-held-paths.js";
import { scanGonePaths } from "../src/agent-memory-paths-gone.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { findSupersededMemory, supersedeAgentMemory } from "../src/agent-memory-supersede.js";
import { readMemoryUse, scanUnusedMemory } from "../src/agent-memory-unused.js";
import { MAXIMUM_PRIVATE_RECORD_BYTES } from "../src/instruction-capture-private-file.js";
import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";

// ADR-0726 decision 4: memory is bounded by flow; entries rest on evidence, never on age.

const execute = promisify(execFile);
const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const session = (index: number) => `sha256:${index.toString(16).padStart(64, "0")}`;
const verified = async () => ({ verdict: "verified" as const });

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-retire-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_retire1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
}

const lesson = (subject: string, paths: string[], text = `A lesson on ${subject}.`) =>
  ({
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "decision",
    text,
    scope: { paths, actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  }) satisfies AgentMemoryEntry;

async function bySubject(storage: ProjectStorage) {
  return new Map(
    (await readAgentMemory(storage, agentId)).entries.map((stored) => [
      stored.entry.subject,
      stored,
    ]),
  );
}

/** Gives `itemId`'s text to the session `index`. */
const deliver = (storage: ProjectStorage, index: number, itemId: string, at: string) =>
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: session(index),
      agentId,
      adapter: "claude",
      turnDigest: session(999),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 10,
      memory: {
        selectedMemoryIds: [itemId],
        loadedMemory: [{ itemId, form: "text", anchors: "none" }],
        omittedMemory: [],
      },
    },
    new Date(at),
  );

describe("entries at rest on evidence (ADR-0726 decision 4)", () => {
  it("rests an entry whose every path the base branch deleted, never one only a branch holds, and wakes it when they return", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const git = (...args: string[]) =>
      execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ]);
    await git("init", "-q", "-b", "main");
    await mkdir(resolve(root, "old"), { recursive: true });
    await writeFile(resolve(root, "old/a.ts"), "a\n");
    await writeFile(resolve(root, "kept.ts"), "k\n");
    await git("add", "old", "kept.ts");
    await git("commit", "-q", "-m", "start");
    for (const entry of [
      lesson("old", ["old/"]),
      lesson("half", ["old/a.ts", "kept.ts"]),
      lesson("branch-only", ["fresh/b.ts"]),
      lesson("glob", ["old/*.ts"]),
    ])
      await recordAgentMemory(storage, { entry, checkEvidence: verified });
    const now = new Date("2026-12-06T10:00:00.000Z");
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({ dormant: 0 });
    await git("rm", "-q", "-r", "old");
    await git("commit", "-q", "-m", "drop old");
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({
      status: "scanned",
      dormant: 2,
    });
    const rested = await bySubject(storage);
    expect(rested.get("old")!.entry.dormant).toMatchObject({
      reason: "paths_gone",
      paths: ["old/"],
    });
    expect(rested.get("glob")!.entry.dormant).toMatchObject({ reason: "paths_gone" });
    expect(rested.get("half")!.entry.dormant ?? null).toBeNull();
    expect(rested.get("branch-only")!.entry.dormant ?? null).toBeNull();
    // The same tip is not read again.
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({
      status: "unchanged",
    });
    await git("revert", "--no-edit", "HEAD");
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({ woken: 2 });
    const woken = (await bySubject(storage)).get("old")!.entry;
    expect(woken.dormant ?? null).toBeNull();
    // Rested and woken, its words are still as old as they were (ADR-1087).
    expect(woken).toMatchObject({
      recordedAt: now.toISOString(),
      writtenAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("judges by the branch work lands on, also when nobody pushes it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-base-"));
    roots.push(root);
    const git = (...args: string[]) =>
      execute("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
      });
    const commit = (message: string) => git("commit", "-q", "--allow-empty", "-m", message);
    expect(await baseRef(root)).toBeNull();
    await git("init", "-q", "-b", "main");
    await commit("start");
    expect(await baseRef(root)).toBe("refs/heads/main");
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    expect(await baseRef(root)).toBe("refs/remotes/origin/main");
    // The owner lands on the local branch and does not push: the remote's copy stays behind.
    await commit("landed here");
    expect(await baseRef(root)).toBe("refs/heads/main");
    // A local branch that only lags is not where work lands.
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    await git("reset", "-q", "--hard", "HEAD~1");
    expect(await baseRef(root)).toBe("refs/remotes/origin/main");
  });

  it("asks only the commits since the last scan for paths the base branch never held", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const commit = async (message: string, ...change: string[]) => {
      const identity = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
      if (change.length > 0) await execute("git", ["-C", root, ...change]);
      await execute("git", [
        ...["-C", root, ...identity, "commit", "-q", "--allow-empty", "-m", message],
      ]);
    };
    await execute("git", ["-C", root, "init", "-q", "-b", "main"]);
    await commit("start");
    for (const name of ["a", "b", "c"])
      await recordAgentMemory(storage, {
        entry: lesson(name, [`fresh/${name}.ts`]),
        checkEvidence: verified,
      });
    const now = new Date("2026-12-06T10:00:00.000Z");
    /** What one scan found, and the `git log` processes it started. */
    const scan = async () => {
      const observer = observeProcessCost();
      try {
        const { dormant } = await scanGonePaths({ store: storage, root, now });
        const scopes = Object.values(observer.snapshot().scopes);
        return {
          dormant,
          logs: scopes.reduce((sum, scope) => sum + (scope.gitProcesses.log ?? 0), 0),
        };
      } finally {
        observer.close();
      }
    };
    expect(await scan()).toEqual({ dormant: 0, logs: 3 });
    await commit("elsewhere");
    expect(await scan()).toEqual({ dormant: 0, logs: 1 });
    // One path came and went between two scans: it is gone, and the other two still never were.
    await mkdir(resolve(root, "fresh"));
    await writeFile(resolve(root, "fresh/a.ts"), "a\n");
    await commit("add", "add", "fresh/a.ts");
    await commit("drop", "rm", "-q", "fresh/a.ts");
    expect(await scan()).toEqual({ dormant: 1, logs: 4 });
    await commit("elsewhere again");
    expect(await scan()).toEqual({ dormant: 0, logs: 1 });
    // A tip Git no longer knows answers nothing, so each path is asked in full.
    const path = resolve(root, AGENT_MEMORY_STATE_ROOT, "paths-gone.json");
    const kept = JSON.parse(await readFile(path, "utf8")) as { neverHeld: { paths: string[] } };
    expect(kept.neverHeld.paths).toEqual(["fresh/b.ts", "fresh/c.ts"]);
    const unknownTip = { ...kept.neverHeld, tip: "f".repeat(40) };
    await writeFile(path, JSON.stringify({ ...kept, neverHeld: unknownTip }));
    await commit("elsewhere a third time");
    expect(await scan()).toEqual({ dormant: 0, logs: 3 });
  });

  it("keeps what it found of more paths than a default record holds", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const commit = (message: string) =>
      execute("git", [
        ...["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid"],
        ...["commit", "-q", "--allow-empty", "-m", message],
      ]);
    await execute("git", ["-C", root, "init", "-q", "-b", "main"]);
    await commit("start");
    // Paths near 1,000 characters pass the bound with few entries, each of which costs one read.
    const folder = Array.from({ length: 10 }, () => "deep".repeat(24)).join("/");
    const paths = Array.from({ length: 72 }, (_, at) => `${folder}/${at}.ts`);
    for (const [at, path] of paths.entries())
      await recordAgentMemory(storage, {
        entry: lesson(`long-${at}`, [path]),
        checkEvidence: verified,
      });
    const scan = async () => {
      const observer = observeProcessCost();
      try {
        const now = new Date("2026-12-06T10:00:00.000Z");
        const { status } = await scanGonePaths({ store: storage, root, now });
        const scopes = Object.values(observer.snapshot().scopes);
        return {
          status,
          logs: scopes.reduce((sum, scope) => sum + (scope.gitProcesses.log ?? 0), 0),
        };
      } finally {
        observer.close();
      }
    };
    expect(await scan()).toEqual({ status: "scanned", logs: paths.length });
    const file = resolve(root, AGENT_MEMORY_STATE_ROOT, "paths-gone.json");
    expect((await stat(file)).size).toBeGreaterThan(MAXIMUM_PRIVATE_RECORD_BYTES);
    expect(await scan()).toEqual({ status: "unchanged", logs: 0 });
    await commit("elsewhere");
    expect(await scan()).toEqual({ status: "scanned", logs: 1 });
  });

  it("finds a path that came and went on a merged branch, whichever scan asks first", async () => {
    const now = new Date("2026-12-06T10:00:00.000Z");
    for (const scanBefore of [true, false]) {
      const storage = await project();
      const root = storage.paths.repositoryRoot;
      const git = (...args: string[]) =>
        execute("git", [
          ...["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid"],
          ...args,
        ]);
      const empty = (message: string) => git("commit", "-q", "--allow-empty", "-m", message);
      await git("init", "-q", "-b", "main");
      await writeFile(resolve(root, "kept.ts"), "k\n");
      await git("add", "kept.ts");
      await git("commit", "-q", "-m", "start");
      await recordAgentMemory(storage, {
        entry: lesson("side", ["side.ts"]),
        checkEvidence: verified,
      });
      if (scanBefore)
        expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({ dormant: 0 });
      await git("switch", "-q", "-c", "side");
      await writeFile(resolve(root, "side.ts"), "s\n");
      await git("add", "side.ts");
      await git("commit", "-q", "-m", "add");
      await git("rm", "-q", "side.ts");
      await git("commit", "-q", "-m", "drop");
      await git("switch", "-q", "main");
      await empty("elsewhere");
      await git("merge", "-q", "--no-ff", "-m", "merge side", "side");
      expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({ dormant: 1 });
      // The other merge order, main into the side and then main forward to it, changes nothing.
      await git("switch", "-q", "side");
      await empty("on");
      await git("merge", "-q", "-m", "merge main", "main");
      await git("switch", "-q", "main");
      await git("merge", "-q", "--ff-only", "side");
      expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({
        status: "scanned",
        dormant: 0,
        woken: 0,
      });
      expect((await bySubject(storage)).get("side")!.entry.dormant?.reason).toBe("paths_gone");
    }
  });

  it("goes on past a path outside the repository, and past a kept answer of another shape", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const identity = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    const commit = (message: string) =>
      execute("git", ["-C", root, ...identity, "commit", "-q", "--allow-empty", "-m", message]);
    await execute("git", ["-C", root, "init", "-q", "-b", "main"]);
    await commit("start");
    for (const [name, path] of [
      ["outside", "../x"],
      ["fresh", "fresh.ts"],
    ] as const)
      await recordAgentMemory(storage, { entry: lesson(name, [path]), checkEvidence: verified });
    const now = new Date("2026-12-06T10:00:00.000Z");
    const scan = async () => (await scanGonePaths({ store: storage, root, now })).status;
    expect([await scan(), await scan()]).toEqual(["scanned", "unchanged"]);
    const file = resolve(root, AGENT_MEMORY_STATE_ROOT, "paths-gone.json");
    const kept = JSON.parse(await readFile(file, "utf8")) as { neverHeld: object };
    expect(kept.neverHeld).toMatchObject({ paths: ["fresh.ts"] });
    await writeFile(
      file,
      JSON.stringify({ ...kept, neverHeld: { ...kept.neverHeld, paths: ["fresh.ts", 1] } }),
    );
    await commit("elsewhere");
    expect([await scan(), await scan()]).toEqual(["scanned", "unchanged"]);
    expect((await bySubject(storage)).get("outside")!.entry.dormant ?? null).toBeNull();
    // One entry of another shape drops the kept answer, and a tip Git does not know is no answer.
    expect(keptNeverHeld({ tip: "a", paths: ["fresh.ts"] })).not.toBeNull();
    expect(keptNeverHeld({ tip: "a", paths: ["fresh.ts", 1] })).toBeNull();
    expect(await heldPathReader(root, "0".repeat(40), null).heldOnce("fresh.ts")).toBeNull();
  });

  it("says a path's history could not be read, and reads the same tip again", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const git = (...args: string[]) =>
      execute("git", [
        ...["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid"],
        ...args,
      ]);
    await git("init", "-q", "-b", "main");
    await writeFile(resolve(root, "gone.ts"), "g\n");
    await git("add", "gone.ts");
    await git("commit", "-q", "-m", "start");
    const first = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("rm", "-q", "gone.ts");
    await git("commit", "-q", "--allow-empty", "-m", "drop");
    await recordAgentMemory(storage, {
      entry: lesson("gone", ["gone.ts"]),
      checkEvidence: verified,
    });
    const now = new Date("2026-12-06T10:00:00.000Z");
    // The tip and its tree read, but not the commit before it.
    const object = resolve(root, ".git/objects", first.slice(0, 2), first.slice(2));
    await rename(object, `${object}.away`);
    const failed = { status: "git_failed", dormant: 0 };
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject(failed);
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject(failed);
    await rename(`${object}.away`, object);
    expect(await scanGonePaths({ store: storage, root, now })).toMatchObject({
      status: "scanned",
      dormant: 1,
    });
  });

  it("rests an entry whose text reached 10 sessions with no acknowledgement, counting from its current version", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const unused = await recordAgentMemory(storage, {
      entry: lesson("unused", ["a/"]),
      checkEvidence: verified,
    });
    const used = await recordAgentMemory(storage, {
      entry: lesson("used", ["b/"]),
      checkEvidence: verified,
    });
    // Before the current version: never counted.
    for (let index = 1; index <= 10; index += 1)
      deliver(storage, index, unused.itemId, "2026-11-30T10:00:00.000Z");
    const now = new Date("2026-12-06T10:00:00.000Z");
    expect(await scanUnusedMemory({ store: storage, root, now })).toEqual({ dormant: 0 });
    for (let index = 11; index <= 19; index += 1) {
      deliver(storage, index, unused.itemId, "2026-12-02T10:00:00.000Z");
      deliver(storage, index, used.itemId, "2026-12-02T10:00:00.000Z");
    }
    await acknowledgeKnowledge(storage, {
      sessionDigest: session(12),
      agentId,
      version: 1,
      appliedRuleIds: [],
      appliedMemoryIds: [used.itemId],
      checkoutRuleSetDigest: knowledgeRuleSetDigest([]),
      checkoutRules: [],
      now: new Date("2026-12-02T11:00:00.000Z"),
    });
    // Nine sessions so far; the count carries over to the next scan.
    expect(await scanUnusedMemory({ store: storage, root, now })).toEqual({ dormant: 0 });
    deliver(storage, 20, unused.itemId, "2026-12-03T10:00:00.000Z");
    deliver(storage, 20, used.itemId, "2026-12-03T10:00:00.000Z");
    expect(await scanUnusedMemory({ store: storage, root, now })).toEqual({ dormant: 1 });
    const after = await bySubject(storage);
    expect(after.get("unused")!.entry.dormant).toMatchObject({ reason: "unused", sessions: 10 });
    expect(after.get("unused")!.entry.writtenAt).toBe("2026-12-01T10:00:00.000Z");
    expect(after.get("used")!.entry.dormant ?? null).toBeNull();
  });

  it("goes on from a count larger than a private record's default bound (ADR-0951)", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const { itemId } = await recordAgentMemory(storage, {
      entry: lesson("counted", ["a/"]),
      checkEvidence: verified,
    });
    const now = new Date("2026-12-06T10:00:00.000Z");
    deliver(storage, 1, itemId, "2026-12-02T10:00:00.000Z");
    await scanUnusedMemory({ store: storage, root, now });
    const path = resolve(root, AGENT_MEMORY_STATE_ROOT, "unused.json");
    const kept = JSON.parse(await readFile(path, "utf8")) as { afterSeq: number; items: object };
    const others = Array.from({ length: 1_000 }, (_, index) => [
      `memory_${index.toString(16).padStart(24, "0")}`,
      { since: now.toISOString(), sessions: ["0123456789abcdef"], acknowledged: false },
    ]);
    const mine = { since: "2026-12-01T10:00:00.000Z", sessions: ["seen"], acknowledged: false };
    const items = { ...Object.fromEntries(others), [itemId]: mine };
    await writeFile(path, JSON.stringify({ ...kept, items }));
    expect((await stat(path)).size).toBeGreaterThan(MAXIMUM_PRIVATE_RECORD_BYTES);
    // What agents did with an entry is read from the same record.
    expect((await readMemoryUse(root))(itemId)).toEqual({ sessions: 1, acknowledged: false });
    const listed = vi.spyOn(storage.events, "list");
    await scanUnusedMemory({ store: storage, root, now });
    // The store reads its own versions through the same port, with more event types.
    const count = ["knowledge.delivery.recorded", "knowledge.delivery.acknowledged"].join();
    const starts = listed.mock.calls.flatMap(([query]) =>
      query?.types?.join() === count ? [query.afterSeq] : [],
    );
    expect(kept.afterSeq).toBeGreaterThan(0);
    expect(starts).toEqual([kept.afterSeq]);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ items: { [itemId]: mine } });
  });

  it("supersedes only the agent's own live entry on another subject", async () => {
    const storage = await project();
    const earlier = await recordAgentMemory(storage, {
      entry: lesson("hooks/budget", ["a/"]),
      checkEvidence: verified,
    });
    await expect(
      findSupersededMemory(storage, { agentId, itemId: earlier.itemId, subject: "hooks/budget" }),
    ).rejects.toMatchObject({ code: "agent_memory_invalid" });
    await expect(
      findSupersededMemory(storage, {
        agentId: `agt_${"b".repeat(24)}`,
        itemId: earlier.itemId,
        subject: "hooks/time",
      }),
    ).rejects.toMatchObject({ code: "agent_memory_invalid" });
    const found = await findSupersededMemory(storage, {
      agentId,
      itemId: earlier.itemId,
      subject: "hooks/time",
    });
    const later = await recordAgentMemory(storage, {
      entry: lesson("hooks/time", ["a/"]),
      checkEvidence: verified,
    });
    // Another write lands on it between the check and the rest: the rest is written on that one.
    await recordAgentMemory(storage, {
      entry: lesson("hooks/budget", ["a/"], "Its text, changed meanwhile."),
      checkEvidence: verified,
    });
    expect(
      await supersedeAgentMemory(
        storage,
        found,
        later.itemId,
        new Date("2026-12-06T10:00:00.000Z"),
      ),
    ).toBe("superseded");
    expect((await bySubject(storage)).get("hooks/budget")!.entry).toMatchObject({
      text: "Its text, changed meanwhile.",
      dormant: { reason: "superseded", by: later.itemId },
    });
  });

  it("leaves an entry something else put to rest meanwhile as it is (Bora, #1245)", async () => {
    const storage = await project();
    const earlier = await recordAgentMemory(storage, {
      entry: lesson("hooks/budget", ["a/"]),
      checkEvidence: verified,
    });
    const found = await findSupersededMemory(storage, {
      agentId,
      itemId: earlier.itemId,
      subject: "hooks/time",
    });
    await recordAgentMemory(storage, {
      entry: { ...found.entry, dormant: { reason: "retired", at: "2026-12-06T09:00:00.000Z" } },
      checkEvidence: verified,
    });
    expect(await supersedeAgentMemory(storage, found, "memory_x", new Date())).toBe(
      "already_resting",
    );
    expect((await bySubject(storage)).get("hooks/budget")!.entry.dormant).toMatchObject({
      reason: "retired",
    });
  });
});

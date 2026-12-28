import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  readEffectNotices,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { scanRevertedResults } from "../src/agent-memory-reverts.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";

// ADR-0693 decision 5: a result rests when the base branch no longer holds its commits' changes.
const execute = promisify(execFile);
const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const now = new Date("2026-12-01T12:00:00.000Z");

/** A project in a Git repository on `main`, with its knowledge store at schema 21. */
async function project() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-reverts-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_reverts1" }));
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout.trim();
  await git("init", "-q", "-b", "main");
  await writeFile(resolve(root, ".gitignore"), ".lervo/state/\n");
  await writeFile(resolve(root, "a.txt"), "one\n");
  await writeFile(resolve(root, "b.txt"), "one\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "base");
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  const storage: ProjectStorage = {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
  const change = async (file: string, text: string, message: string) => {
    await writeFile(resolve(root, file), text);
    await git("commit", "-q", "-am", message);
    return git("rev-parse", "HEAD");
  };
  const remember = async (subject: string, commits: string[]) =>
    (
      await recordAgentMemory(storage, {
        entry: result(subject, commits),
        checkEvidence: async () => ({ verdict: "verified" }),
      })
    ).itemId;
  const entryOf = async (itemId: string) =>
    (await readAgentMemory(storage, null)).entries.find((stored) => stored.itemId === itemId)
      ?.entry;
  const dormant = async (itemId: string) => (await entryOf(itemId))?.dormant ?? null;
  const writtenAt = async (itemId: string) => (await entryOf(itemId))?.writtenAt;
  const scan = () => scanRevertedResults({ store: storage, root, now });
  return { root, git, change, remember, dormant, writtenAt, scan };
}

function result(subject: string, commits: string[]): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "result",
    text: `Changed ${subject}.`,
    scope: { paths: [], actions: [] },
    source: {
      origin: "agent_record",
      sessionDigest: null,
      workDigest: null,
      evidence: commits.map((sha) => ({ kind: "commit" as const, sha: sha.slice(0, 9) })),
    },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: now.toISOString(),
  };
}

describe("a reverted result, from the base branch (ADR-0693 decision 5)", () => {
  it("rests when the base branch reverts it, wakes on the revert's revert, rests again on a third", async () => {
    const { git, change, remember, dormant, writtenAt, scan, root } = await project();
    const c = await change("a.txt", "two\n", "change a");
    const itemId = await remember("a/two", [c]);
    await git("revert", "--no-edit", "HEAD");
    const r = await git("rev-parse", "HEAD");
    expect(await scan()).toMatchObject({ status: "scanned", dormant: 1 });
    expect(await dormant(itemId)).toMatchObject({
      reason: "reverted",
      revertCommit: r,
      revertedCommits: [c],
    });
    // Its words are as old as they were, whatever was marked on it (ADR-1087).
    expect(await writtenAt(itemId)).toBe(now.toISOString());
    expect((await readEffectNotices(root)).at(-1)).toMatchObject({
      effect: "agent_memory_dormant",
      undo: `git revert ${r}`,
    });
    await git("revert", "--no-edit", "HEAD");
    expect(await scan()).toMatchObject({ woken: 1 });
    expect(await dormant(itemId)).toBeNull();
    expect((await readEffectNotices(root)).at(-1)).toMatchObject({
      effect: "agent_memory_awake",
      undo: `git revert ${await git("rev-parse", "HEAD")}`,
    });
    await git("revert", "--no-edit", "HEAD");
    expect(await scan()).toMatchObject({ dormant: 1 });
  });

  it("keeps a result awake through a squash that lists a revert and its own revert", async () => {
    const { git, change, remember, dormant, scan } = await project();
    const c = await change("a.txt", "two\n", "change a");
    const itemId = await remember("a/two", [c]);
    await git("checkout", "-q", "-b", "feat");
    await git("revert", "--no-edit", "HEAD");
    await git("revert", "--no-edit", "HEAD");
    await change("b.txt", "two\n", "other work");
    await git("checkout", "-q", "main");
    await git("merge", "--squash", "-q", "feat");
    const body = (await git("log", "--format=%B", "main..feat")).trim();
    await git("commit", "-q", "-m", `Squash feat\n\n${body}`);
    expect(await scan()).toMatchObject({ status: "scanned", dormant: 0 });
    expect(await dormant(itemId)).toBeNull();
  });

  it("ignores a revert that lives only off the base branch, as after a rebase", async () => {
    const { git, change, remember, dormant, scan } = await project();
    const c = await change("a.txt", "two\n", "change a");
    const itemId = await remember("a/two", [c]);
    await git("checkout", "-q", "-b", "feat");
    await git("revert", "--no-edit", c);
    await git("rebase", "-q", "main");
    expect(await scan()).toMatchObject({ dormant: 0 });
    expect(await dormant(itemId)).toBeNull();
  });

  it("leaves a partly reverted result awake, and rests one whose merge was reverted", async () => {
    const { git, change, remember, dormant, scan } = await project();
    const one = await change("a.txt", "two\n", "change a");
    const two = await change("b.txt", "two\n", "change b");
    const partly = await remember("ab/two", [one, two]);
    await git("revert", "--no-edit", one);
    await scan();
    expect(await dormant(partly)).toBeNull();

    await git("checkout", "-q", "-b", "feature");
    const c1 = await change("a.txt", "three\n", "feature a");
    const c2 = await change("b.txt", "three\n", "feature b");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge feature", "feature");
    const m = await git("rev-parse", "HEAD");
    const merged = await remember("feature/three", [c1, c2, m]);
    await git("revert", "--no-edit", "-m", "1", m);
    expect(await scan()).toMatchObject({ dormant: 1 });
    expect(await dormant(merged)).toMatchObject({ reason: "reverted" });
  });

  it("leaves unmerged work, and a result no revert names, awake", async () => {
    const { git, change, remember, dormant, scan } = await project();
    // A result resting on a commit that is not on the base branch yet.
    await git("checkout", "-q", "-b", "feature");
    const unmerged = await remember("feature/a", [await change("a.txt", "two\n", "feature a")]);
    await git("checkout", "-q", "main");
    // A result whose line a later commit removed, with no revert of it anywhere.
    const added = await change("b.txt", "one\ntwo\n", "add a line");
    const removedLater = await remember("b/two", [added]);
    await change("b.txt", "one\n", "drop the line again");
    // An unrelated revert lands on the base branch.
    const other = await change("a.txt", "three\n", "unrelated");
    await git("revert", "--no-edit", other);
    expect(await scan()).toMatchObject({ status: "scanned", dormant: 0 });
    expect(await dormant(unmerged)).toBeNull();
    expect(await dormant(removedLater)).toBeNull();
  });
});

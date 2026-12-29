import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  recordEffectNotice,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@lervo/project", async (actual) => {
  const project = await actual<typeof import("@lervo/project")>();
  return { ...project, recordEffectNotice: vi.fn(project.recordEffectNotice) };
});
vi.mock("../src/agent-memory-pushed-change.js", async (actual) => {
  const change = await actual<typeof import("../src/agent-memory-pushed-change.js")>();
  return {
    ...change,
    changedFiles: vi.fn(change.changedFiles),
    filesAt: vi.fn(change.filesAt),
  };
});
vi.mock("../src/knowledge-store.js", async (actual) => {
  const store = await actual<typeof import("../src/knowledge-store.js")>();
  return { ...store, readKnowledgeStore: vi.fn(store.readKnowledgeStore) };
});

import { createAgentMemoryEvidenceCheck } from "../src/agent-memory-evidence.js";
import { changedFiles, filesAt } from "../src/agent-memory-pushed-change.js";
import { AGENT_MEMORY_STATE_ROOT } from "../src/agent-memory-git.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { backfillLessonFiles } from "../src/agent-memory-lesson-files.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";

// ADR-1074: lessons kept on the folders of a large change get that change's files, once.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const run = promisify(execFile);
const verified = async () => ({ verdict: "verified" as const });
const now = new Date("2026-12-07T10:00:00.000Z");
const evidence = (repositoryRoot: string) =>
  createAgentMemoryEvidenceCheck({
    repositoryRoot,
    readPlanLedger: () => {
      throw new Error("no lesson here rests on a plan item");
    },
  });

async function project(): Promise<{ root: string; storage: ProjectStorage }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lesson-files-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_agent_memory01" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  const storage: ProjectStorage = {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
  return { root, storage };
}

const git = async (root: string, ...args: string[]) =>
  (
    await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
    })
  ).stdout.trim();

/** Commits `files` in `root` as one change and returns the commit. */
async function commitFiles(root: string, files: readonly string[]): Promise<string> {
  for (const file of files) {
    await mkdir(resolve(root, file, ".."), { recursive: true });
    await writeFile(resolve(root, file), file);
  }
  await git(root, "add", "--", ...files);
  await git(root, "commit", "-q", "-m", "change");
  return git(root, "rev-parse", "HEAD");
}

async function gitProject() {
  const opened = await project();
  await git(opened.root, "init", "-q");
  await commitFiles(opened.root, ["README.md"]);
  return opened;
}

const under = (folder: string, count = 10) =>
  Array.from({ length: count }, (_, at) => `${folder}/f-${at}.ts`);
const changed = [...under("apps/cli/src"), ...under("packages/x/src")];
const folders = ["apps/cli/src/", "packages/x/src/"];

function lesson(
  subject: string,
  commit: string | null,
  overrides: Partial<AgentMemoryEntry> = {},
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "feedback",
    text: `Sent back: ${subject}.`,
    scope: { paths: folders, actions: [] },
    source: {
      origin: "observed",
      sessionDigest: null,
      workDigest: null,
      evidence: commit === null ? [] : [{ kind: "commit", sha: commit }],
    },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const write = (storage: ProjectStorage, entry: AgentMemoryEntry) =>
  recordAgentMemory(storage, { entry, checkEvidence: verified });

async function filesHeld(storage: ProjectStorage): Promise<Record<string, unknown>> {
  return Object.fromEntries(
    (await readAgentMemory(storage, agentId)).entries.map(({ entry }) => [
      entry.subject,
      entry.scope.files?.toSorted(),
    ]),
  );
}
const stateFile = (root: string) => resolve(root, AGENT_MEMORY_STATE_ROOT, "lesson-files.json");

describe("giving older lessons their exact files (ADR-1074)", () => {
  it("adds the commit's files to a judged lesson on folders, and nothing else", async () => {
    const { root, storage } = await gitProject();
    const commit = await commitFiles(root, changed);
    await write(storage, lesson("sent-back/a/b", commit));
    await write(storage, lesson("failed-check/0123456789abcdef", commit));
    const before = readKnowledgeStore(storage).version;

    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({
      status: "completed",
      changed: 2,
      kept: 0,
      version: before + 1,
    });
    const { entries } = await readAgentMemory(storage, agentId);
    const sentBack = entries.find(({ entry }) => entry.subject === "sent-back/a/b")!.entry;
    const expected = lesson("sent-back/a/b", commit);
    expect({
      ...sentBack,
      scope: { ...sentBack.scope, files: sentBack.scope.files!.toSorted() },
    }).toEqual({ ...expected, scope: { ...expected.scope, files: changed.toSorted() } });
    expect((await filesHeld(storage))["failed-check/0123456789abcdef"]).toEqual(changed.toSorted());
    expect(await readEffectNotices(root)).toEqual([
      expect.objectContaining({
        effect: "agent_memory_lesson_files",
        noticeId: `agent_memory_lesson_files:${before + 1}`,
        reason: expect.stringMatching(/^2 lessons .*; 0 keep only their folders/u),
      }),
    ]);
    expect(JSON.parse(await readFile(stateFile(root), "utf8"))).toMatchObject({
      changed: 2,
      kept: 0,
      version: before + 1,
      unsent: null,
    });

    // Once per checkout, and another checkout of the project marks nothing twice.
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({
      status: "done_before",
    });
    await rm(stateFile(root));
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({
      status: "completed",
      changed: 0,
      kept: 0,
      version: null,
    });
    expect(readKnowledgeStore(storage).version).toBe(before + 1);
  });

  it("leaves what it must not mark: files held, exact paths, the agent's own, and risen lessons", async () => {
    const { root, storage } = await gitProject();
    const commit = await commitFiles(root, changed);
    const own = { origin: "agent_record" as const, sessionDigest: null, workDigest: null };
    await write(
      storage,
      lesson("sent-back/held/a", commit, {
        scope: { paths: folders, files: [changed[0]!], actions: [] },
      }),
    );
    await write(
      storage,
      lesson("sent-back/exact/a", commit, { scope: { paths: [changed[0]!], actions: [] } }),
    );
    await write(
      storage,
      lesson("sent-back/risen/a", commit, {
        source: { ...lesson("", commit).source, origin: "rise" },
        level: "repository",
        rise: {
          role: null,
          shape: "instruction",
          at: "2026-12-01T10:00:00.000Z",
          sources: ["1", "2"].map((digit) => `memory_${digit.repeat(24)}`),
        },
      }),
    );
    await write(
      storage,
      lesson("apps/own", commit, {
        source: { ...own, evidence: [{ kind: "commit", sha: commit }] },
      }),
    );
    const before = readKnowledgeStore(storage).version;
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({
      status: "completed",
      changed: 0,
      kept: 0,
      version: null,
    });
    expect(readKnowledgeStore(storage).version).toBe(before);
    expect(await readEffectNotices(root)).toEqual([]);
    expect(await filesHeld(storage)).toEqual({
      "sent-back/held/a": [changed[0]],
      "sent-back/exact/a": undefined,
      "sent-back/risen/a": undefined,
      "apps/own": undefined,
    });
  });

  it("gives a lesson that names a file beside its folders that file too", async () => {
    const { root, storage } = await gitProject();
    const commit = await commitFiles(root, [...changed, "package.json", "package.json5"]);
    const scope = { paths: ["apps/cli/src/", "package.json"], actions: [] };
    await write(storage, lesson("sent-back/a/b", commit, { scope }));
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toMatchObject({ changed: 1 });
    expect(await filesHeld(storage)).toEqual({
      "sent-back/a/b": [...under("apps/cli/src"), "package.json"].toSorted(),
    });
  });

  it("reads the repository itself, as older lessons name it, as every file of the change", async () => {
    const { root, storage } = await gitProject();
    const whole = [...changed, "package.json"];
    const commit = await commitFiles(root, whole);
    const scope = { paths: ["apps/cli/src/", "./"], actions: [] };
    await write(storage, lesson("sent-back/a/b", commit, { scope }));
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toMatchObject({ changed: 1, kept: 0 });
    expect(await filesHeld(storage)).toEqual({ "sent-back/a/b": whole.toSorted() });
  });

  describe("the files a reason names outside the judged change", () => {
    const made = "apps/cli/src/made-by-the-fix.ts";
    const run = (root: string, store: ProjectStorage) =>
      backfillLessonFiles({ store, root, checkEvidence: evidence(root), now });

    it("are added to every part of the reason, and to no other lesson", async () => {
      const { root, storage } = await gitProject();
      const commit = await commitFiles(root, changed);
      await commitFiles(root, [made]);
      const text = `The guard of ${changed[0]!} now stands in made-by-the-fix.ts.`;
      await write(storage, lesson("sent-back/a/b", commit));
      await write(storage, lesson("sent-back/a/b/2", commit, { text }));
      await write(storage, lesson("sent-back/a/c", commit));
      await write(storage, lesson("sent-back/d/b", commit));
      // A check's log names the tools it ran as well (ADR-0896).
      await write(storage, lesson("failed-check/0123456789abcdef", commit, { text }));
      const other = `agt_${"b".repeat(24)}`;
      await write(storage, lesson("sent-back/a/b", commit, { agentId: other }));

      expect(await run(root, storage)).toMatchObject({ changed: 6, kept: 0 });
      const named = [...changed, made].toSorted();
      expect(await filesHeld(storage)).toEqual({
        "sent-back/a/b": named,
        "sent-back/a/b/2": named,
        "sent-back/a/c": changed.toSorted(),
        "sent-back/d/b": changed.toSorted(),
        "failed-check/0123456789abcdef": changed.toSorted(),
      });
      const [others] = (await readAgentMemory(storage, other)).entries;
      expect(others!.entry.scope.files!.toSorted()).toEqual(changed.toSorted());
    });

    it("are those of the base branch, not of the branch this checkout stands on", async () => {
      const { root, storage } = await gitProject();
      await git(root, "branch", "-M", "main");
      const commit = await commitFiles(root, changed);
      await git(root, "checkout", "-q", "-b", "elsewhere");
      await commitFiles(root, [made]);
      await write(storage, lesson("sent-back/a/b", commit, { text: `See ${made}.` }));
      expect(await run(root, storage)).toMatchObject({ changed: 1 });
      expect(await filesHeld(storage)).toEqual({ "sent-back/a/b": changed.toSorted() });
    });

    it("count toward the bound of an entry, past which it keeps its folders", async () => {
      const { root, storage } = await gitProject();
      const full = await commitFiles(root, under("large", 512));
      await commitFiles(root, ["large/named.ts"]);
      const scope = { paths: ["large/"], actions: [] };
      await write(storage, lesson("sent-back/full/a", full, { scope }));
      await write(storage, lesson("sent-back/over/a", full, { scope, text: "See named.ts." }));
      expect(await run(root, storage)).toMatchObject({ changed: 1, kept: 1 });
      const held = await filesHeld(storage);
      expect(held["sent-back/full/a"]).toHaveLength(512);
      expect(held["sent-back/over/a"]).toBeUndefined();
    });

    it("fail the step while Git cannot list them, and are read next time", async () => {
      const { root, storage } = await gitProject();
      await write(storage, lesson("sent-back/a/b", await commitFiles(root, changed)));
      vi.mocked(filesAt).mockRejectedValueOnce(new Error("Git could not answer ls-tree"));
      await expect(run(root, storage)).rejects.toThrow("Git could not answer ls-tree");
      expect(await filesHeld(storage)).toEqual({ "sent-back/a/b": undefined });
      expect(await run(root, storage)).toMatchObject({ changed: 1 });
    });
  });

  describe("the places a check says it failed at", () => {
    const outside = "test/broken-by-it.test.ts";
    const tool = "scripts/check-docs.mjs";
    const text = `Check "Test" failed at 1234567: $ node ${tool} | ${outside}:12 AssertionError`;
    const check = "failed-check/0123456789abcdef";
    const run = (root: string, store: ProjectStorage) =>
      backfillLessonFiles({ store, root, checkEvidence: evidence(root), now });
    /** A project whose base branch holds a test and a tool, and the commit of a large change. */
    const broken = async () => {
      const opened = await gitProject();
      await commitFiles(opened.root, [outside, tool]);
      return { ...opened, commit: await commitFiles(opened.root, changed) };
    };

    it("join the files of its large change, and no tool it ran does", async () => {
      const { root, storage, commit } = await broken();
      await write(storage, lesson(check, commit, { text }));
      expect(await run(root, storage)).toMatchObject({ changed: 1, kept: 0 });
      expect(await filesHeld(storage)).toEqual({ [check]: [...changed, outside].toSorted() });
    });

    it("join exact files too, in an entry's paths while they fit and beside them past that", async () => {
      const { root, storage, commit } = await broken();
      const scopes = [
        { paths: [changed[0]!], actions: ["edit" as const] },
        { paths: changed.slice(0, 16), actions: [] },
        { paths: folders, files: changed, actions: [] },
        { paths: [outside], actions: [] },
      ];
      const subjects = scopes.map((_, at) => `failed-check/${String(at).repeat(16)}`);
      for (const [at, scope] of scopes.entries())
        await write(storage, lesson(subjects[at]!, commit, { text, scope }));
      // A reason work was sent back for on exact files names what its reviewer chose to name.
      await write(storage, lesson("sent-back/a/b", commit, { text, scope: scopes[0]! }));

      expect(await run(root, storage)).toMatchObject({ changed: 3, kept: 0 });
      const { entries } = await readAgentMemory(storage, agentId);
      const scopeOf = (subject: string) =>
        entries.find(({ entry }) => entry.subject === subject)!.entry.scope;
      expect(subjects.map(scopeOf)).toEqual([
        { paths: [changed[0], outside], actions: ["edit"] },
        {
          paths: ["apps/cli/src/", "packages/x/src/", "test/"],
          files: [...changed.slice(0, 16), outside],
          actions: [],
        },
        { paths: folders, files: [...changed, outside], actions: [] },
        { paths: [outside], actions: [] },
      ]);
      expect(scopeOf("sent-back/a/b").paths).toEqual([changed[0]]);
    });

    it("leave a lesson as it is when they would pass an entry's bound, and count it", async () => {
      const { root, storage, commit } = await broken();
      const scope = { paths: ["large/"], files: under("large", 512), actions: [] };
      await write(storage, lesson(check, commit, { text, scope }));
      expect(await run(root, storage)).toMatchObject({ changed: 0, kept: 1 });
      expect((await filesHeld(storage))[check]).toHaveLength(512);
    });

    it.each([{}, { filling: 1 }])("come once after an earlier filling (%o)", async (earlier) => {
      const { root, storage, commit } = await broken();
      const scope = { paths: folders, files: changed, actions: [] };
      await write(storage, lesson(check, commit, { text, scope }));
      await mkdir(resolve(stateFile(root), ".."), { recursive: true });
      await writeFile(
        stateFile(root),
        JSON.stringify({ schemaVersion: 1, ...earlier, doneAt: now.toISOString() }),
        { mode: 0o600 },
      );
      expect(await run(root, storage)).toMatchObject({ status: "completed", changed: 1 });
      expect(await filesHeld(storage)).toEqual({ [check]: [...changed, outside].toSorted() });
      expect(await run(root, storage)).toEqual({ status: "done_before" });
    });
  });

  it("keeps the folders of a lesson whose files Git cannot tell, and counts it", async () => {
    const { root, storage } = await gitProject();
    const commit = await commitFiles(root, changed);
    const large = await commitFiles(root, under("large", 513));
    await write(storage, lesson("sent-back/known/a", commit));
    await write(storage, lesson("sent-back/none/a", null));
    await write(storage, lesson("sent-back/gone/a", "1".repeat(40)));
    // One of its folders holds none of the commit's files, so the commit is not the whole change.
    await write(
      storage,
      lesson("sent-back/part/a", commit, {
        scope: { paths: [...folders, "docs/"], actions: [] },
      }),
    );
    await write(
      storage,
      lesson("sent-back/large/a", large, { scope: { paths: ["large/"], actions: [] } }),
    );
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toMatchObject({
      changed: 1,
      kept: 4,
    });
    const held = await filesHeld(storage);
    expect(Object.keys(held).filter((subject) => held[subject] !== undefined)).toEqual([
      "sent-back/known/a",
    ]);
    const [notice] = await readEffectNotices(root);
    expect(notice!.reason).toContain("; 4 keep only their folders");
  });

  it("fails with the reason when Git could not read a commit it holds, and reads it next time", async () => {
    const { root, storage } = await gitProject();
    const read = await commitFiles(root, changed);
    const refused = await commitFiles(root, under("docs/a"));
    await write(storage, lesson("sent-back/read/a", read));
    await write(
      storage,
      lesson("sent-back/refused/a", refused, { scope: { paths: ["docs/a/"], actions: [] } }),
    );
    const real = vi.mocked(changedFiles).getMockImplementation()!;
    vi.mocked(changedFiles).mockImplementation((at, commit, base) =>
      commit === refused ? Promise.reject(new Error("Git timed out")) : real(at, commit, base),
    );
    const run = () =>
      backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now });
    try {
      await expect(run()).rejects.toThrow(`(1 unread): ${refused}: Git timed out`);
    } finally {
      vi.mocked(changedFiles).mockImplementation(real);
    }
    // One not read is neither marked nor counted as kept on its folders for good.
    expect(JSON.parse(await readFile(stateFile(root), "utf8"))).toMatchObject({
      changed: 1,
      kept: 0,
    });
    // The one it could read is marked all the same.
    expect(await filesHeld(storage)).toMatchObject({
      "sent-back/read/a": expect.any(Array),
      "sent-back/refused/a": undefined,
    });
    expect(await run()).toMatchObject({ changed: 1, kept: 0 });
    expect((await filesHeld(storage))["sent-back/refused/a"]).toHaveLength(10);
    expect(await run()).toEqual({ status: "done_before" });
  });

  it("fails with the reason when Git does not say whether it holds a commit", async () => {
    const { root, storage } = await gitProject();
    await write(storage, lesson("sent-back/a/b", await commitFiles(root, changed)));
    await expect(
      backfillLessonFiles({
        store: storage,
        root,
        checkEvidence: async () => ({ verdict: "unverified", reason: "git_unavailable" }),
        now,
      }),
    ).rejects.toThrow("git_unavailable");
    expect(await filesHeld(storage)).toEqual({ "sent-back/a/b": undefined });
  });

  it("writes nothing when an item moved after it was read, and marks it next time", async () => {
    const { root, storage } = await gitProject();
    const commit = await commitFiles(root, changed);
    await write(storage, lesson("sent-back/a/b", commit));
    const read = readKnowledgeStore(storage);
    await write(storage, lesson("sent-back/a/b", commit, { text: "Written meanwhile." }));
    vi.mocked(readKnowledgeStore).mockImplementationOnce(() => read);
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({ status: "moved" });
    expect(await filesHeld(storage)).toEqual({ "sent-back/a/b": undefined });
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toMatchObject({ changed: 1 });
    const { entry } = (await readAgentMemory(storage, agentId)).entries[0]!;
    expect(entry).toMatchObject({ text: "Written meanwhile." });
  });

  it("keeps a notice the journal refused, and sends it on a later run", async () => {
    const { root, storage } = await gitProject();
    await write(storage, lesson("sent-back/a/b", await commitFiles(root, changed)));
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("journal locked"));
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toMatchObject({ changed: 1 });
    expect(await readEffectNotices(root)).toEqual([]);
    expect(
      await backfillLessonFiles({ store: storage, root, checkEvidence: evidence(root), now }),
    ).toEqual({
      status: "done_before",
    });
    expect(await readEffectNotices(root)).toHaveLength(1);
    expect(JSON.parse(await readFile(stateFile(root), "utf8"))).toMatchObject({ unsent: null });
  });
});

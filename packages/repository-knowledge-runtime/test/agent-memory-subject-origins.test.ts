import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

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
vi.mock("../src/knowledge-store.js", async (actual) => {
  const store = await actual<typeof import("../src/knowledge-store.js")>();
  return { ...store, readKnowledgeStore: vi.fn(store.readKnowledgeStore) };
});

import { AGENT_MEMORY_STATE_ROOT } from "../src/agent-memory-git.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import {
  agentMemoryFirstContentHash,
  backfillSubjectOrigins,
} from "../src/agent-memory-subject-origins.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";

// #1381: lessons written before `subjectFrom` are judged once from their first version.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const verified = async () => ({ verdict: "verified" as const });
const now = new Date("2026-12-07T10:00:00.000Z");

async function project(): Promise<{ root: string; storage: ProjectStorage }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-subject-origins-"));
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

function lesson(
  subject: string,
  paths: string[],
  text: string,
  origin: AgentMemoryEntry["source"]["origin"] = "agent_record",
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "decision",
    text,
    scope: { paths, actions: [] },
    source: { origin, sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

const write = (storage: ProjectStorage, entry: AgentMemoryEntry) =>
  recordAgentMemory(storage, { entry, checkEvidence: verified });

async function origins(storage: ProjectStorage): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await readAgentMemory(storage, agentId)).entries.map(({ entry }) => [
      entry.subject,
      entry.subjectFrom ?? "unsaid",
    ]),
  );
}

describe("backfilling who named a lesson's subject (#1381)", () => {
  it("marks from each item's first version only the subjects Lervo named from paths", async () => {
    const { root, storage } = await project();
    // Lervo named it from its paths; a later version named other paths, and still it is Lervo's.
    await write(
      storage,
      lesson("apps/cli/src/work", ["apps/cli/src/work/a.ts"], "First text, by paths."),
    );
    await write(storage, lesson("apps/cli/src/work", ["packages/x/b.ts"], "Second text, named."));
    // Paths in two packages: Lervo named the first one's directory.
    await write(
      storage,
      lesson("apps/cli/src", ["apps/cli/src/a.ts", "packages/x/b.ts"], "Across two packages."),
    );
    // Directory-shaped, but the agent named it: its first paths name another directory.
    await write(storage, lesson("apps/ade", ["apps/ade/src/**"], "A topic the agent named."));
    // Directory-shaped and pathless: the agent named it.
    await write(storage, lesson("apps/ade/src", [], "A pathless topic the agent named."));
    // Its first version was observed, not the agent's record; a later record named paths.
    await write(storage, lesson("plan/abc", ["plan/x.ts"], "An observed result.", "observed"));
    await write(storage, lesson("plan/abc", ["plan/x.ts"], "Then recorded by the agent."));
    const before = readKnowledgeStore(storage).version;

    const outcome = await backfillSubjectOrigins({ store: storage, root, now });

    expect(outcome).toEqual({ status: "completed", changed: 2, version: before + 1 });
    expect(await origins(storage)).toEqual({
      "apps/cli/src/work": "paths",
      "apps/cli/src": "paths",
      "apps/ade": "unsaid",
      "apps/ade/src": "unsaid",
      "plan/abc": "unsaid",
    });
    // One version, which changed only the field: the text is the item's latest.
    const work = (await readAgentMemory(storage, agentId)).entries.find(
      ({ entry }) => entry.subject === "apps/cli/src/work",
    )!;
    expect(work).toMatchObject({ version: before + 1, entry: { text: "Second text, named." } });
    const notices = await readEffectNotices(root);
    expect(notices).toEqual([
      expect.objectContaining({
        effect: "agent_memory_subject_origins",
        noticeId: `agent_memory_subject_origins:${before + 1}`,
        reason: expect.stringMatching(/^2 lessons .* store version \d+ changed only that field$/u),
      }),
    ]);
    const state = JSON.parse(
      await readFile(resolve(root, AGENT_MEMORY_STATE_ROOT, "subject-origins.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(state).toMatchObject({ changed: 2, version: before + 1, unsent: null });

    // Once per checkout: a later run changes nothing, even on a lesson that would qualify.
    await write(storage, lesson("apps/x", ["apps/x/a.ts"], "Written after the backfill ran."));
    expect(await backfillSubjectOrigins({ store: storage, root, now })).toEqual({
      status: "done_before",
    });
    expect((await origins(storage))["apps/x"]).toBe("unsaid");
  });

  it("leaves a lesson that already says who named its subject, writing no version", async () => {
    const { root, storage } = await project();
    // Written with the field: its first version would qualify, but it needs no mark.
    await write(storage, {
      ...lesson("apps/cli/src", ["apps/cli/src/a.ts"], "Written by a CLI that records the field."),
      subjectFrom: "paths",
    });
    const before = readKnowledgeStore(storage).version;

    expect(await backfillSubjectOrigins({ store: storage, root, now })).toEqual({
      status: "completed",
      changed: 0,
      version: null,
    });
    expect(readKnowledgeStore(storage).version).toBe(before);
    expect(await readEffectNotices(root)).toEqual([]);
    expect(await origins(storage)).toEqual({ "apps/cli/src": "paths" });
  });

  it("leaves, from a second checkout, a subject the agent named after the field existed", async () => {
    const { root, storage } = await project();
    expect(await backfillSubjectOrigins({ store: storage, root, now })).toMatchObject({
      status: "completed",
    });
    // Directory-shaped, as its paths would have named it, but the writer says the agent named it.
    await write(storage, {
      ...lesson("apps/cli/src", ["apps/cli/src/a.ts"], "Typed with --learned-new-subject."),
      subjectFrom: "agent",
    });
    // Another worktree of the project reads the same host store with its own state file.
    const second = await mkdtemp(resolve(tmpdir(), "lervo-subject-origins-second-"));
    roots.push(second);
    const before = readKnowledgeStore(storage).version;
    expect(await backfillSubjectOrigins({ store: storage, root: second, now })).toEqual({
      status: "completed",
      changed: 0,
      version: null,
    });
    expect(readKnowledgeStore(storage).version).toBe(before);
    expect(await origins(storage)).toEqual({ "apps/cli/src": "agent" });
  });

  it("judges an item recreated after its removal from its current life's first version", () => {
    const ledger = {
      history: new Map([
        [
          "memory_x",
          [
            { version: 1, contentHash: "sha256:old" },
            { version: 2, contentHash: null },
            { version: 3, contentHash: "sha256:new" },
            { version: 4, contentHash: "sha256:newer" },
          ],
        ],
      ]),
    } as unknown as Parameters<typeof agentMemoryFirstContentHash>[0];
    expect(agentMemoryFirstContentHash(ledger, "memory_x")).toBe("sha256:new");
    expect(agentMemoryFirstContentHash(ledger, "memory_y")).toBeNull();
  });

  it("writes nothing when an item moved after it was read, and judges again next time", async () => {
    const { root, storage } = await project();
    await write(
      storage,
      lesson("apps/cli/src/work", ["apps/cli/src/work/a.ts"], "First text, by paths."),
    );
    const read = readKnowledgeStore(storage);
    // Another session writes the item between the backfill's read and its write.
    await write(
      storage,
      lesson("apps/cli/src/work", ["apps/cli/src/work/a.ts"], "Written meanwhile."),
    );
    vi.mocked(readKnowledgeStore).mockImplementationOnce(() => read);
    expect(await backfillSubjectOrigins({ store: storage, root, now })).toEqual({
      status: "moved",
    });
    expect(await readEffectNotices(root)).toEqual([]);
    expect((await origins(storage))["apps/cli/src/work"]).toBe("unsaid");
    expect(await backfillSubjectOrigins({ store: storage, root, now })).toMatchObject({
      status: "completed",
      changed: 1,
    });
    expect((await origins(storage))["apps/cli/src/work"]).toBe("paths");
  });

  it("keeps a notice the journal refused, and sends it on a later run", async () => {
    const { root, storage } = await project();
    await write(
      storage,
      lesson("apps/cli/src/work", ["apps/cli/src/work/a.ts"], "First text, by paths."),
    );
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("journal locked"));
    const outcome = await backfillSubjectOrigins({ store: storage, root, now });
    expect(outcome).toMatchObject({ status: "completed", changed: 1 });
    expect(await readEffectNotices(root)).toEqual([]);
    const stateFile = resolve(root, AGENT_MEMORY_STATE_ROOT, "subject-origins.json");
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toMatchObject({
      unsent: { effect: "agent_memory_subject_origins" },
    });
    // The store version is written once; the next run only sends the notice.
    expect(await backfillSubjectOrigins({ store: storage, root, now })).toEqual({
      status: "done_before",
    });
    expect(await readEffectNotices(root)).toEqual([
      expect.objectContaining({ effect: "agent_memory_subject_origins" }),
    ]);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toMatchObject({ unsent: null });
  });
});

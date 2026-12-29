import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentMemoryCanonUnchecked } from "../src/agent-memory-canon-state.js";
import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";
import { readDeliverableKnowledgeRules } from "../src/knowledge-store-reads.js";

// ADR-1079: a question is asked for an agent that reads the entry.

vi.mock("../src/instruction-capture-assessment.js", async (original) => ({
  ...(await original<typeof import("../src/instruction-capture-assessment.js")>()),
  runGovernedCaptureCall: vi.fn(),
}));
const governed = vi.mocked(runGovernedCaptureCall);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
beforeEach(() => {
  governed.mockReset();
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const ruleId = `rule_${"1".repeat(24)}`;
const addedRule = `rule_${"2".repeat(24)}`;

const writeRule = (root: string, id: string, text: string) =>
  writeFile(resolve(root, `docs/instructions/generated/${id}.md`), `# Rule ${id}\n\n${text}\n`);

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-reader-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_reader1" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeRule(root, ruleId, "Always squash-merge.");
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  return {
    manifest,
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
}

const addRule = (storage: ProjectStorage) =>
  writeRule(storage.paths.repositoryRoot, addedRule, "Name the branch after the work.");

const decision: AgentMemoryEntry = {
  schemaVersion: 1,
  agentId,
  workspaceId: null,
  subject: "merge/style",
  kind: "decision",
  text: "Merge pull requests with a merge commit.",
  scope: { paths: [], actions: ["merge"] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
};

const record = async (storage: ProjectStorage, entry: Partial<AgentMemoryEntry>) =>
  (
    await recordAgentMemory(storage, {
      entry: { ...decision, ...entry },
      checkEvidence: async () => ({ verdict: "verified" }),
    })
  ).itemId;

const NOW = "2026-12-01T12:00:00.000Z";
/** A pass whose waits between calls end at once. */
const check = (storage: ProjectStorage, now = NOW) =>
  checkAgentMemoryAgainstCanon(
    {
      storage,
      provider: "claude",
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => new Date(now),
    },
    storage,
    async () => undefined,
  );

interface Sent {
  untrustedEntry: { subject: string };
  rules: { ruleId: string }[];
}
/** What call `index` asked; its rules stand in its shared context after one line of words. */
async function sent(index: number): Promise<Sent> {
  const input = governed.mock.calls[index]![0];
  const request = (await input.request()) as unknown as Omit<Sent, "rules">;
  const shared = input.sharedContext!;
  return { ...request, rules: JSON.parse(shared.slice(shared.indexOf("\n") + 1)) };
}

/** Answers every call with the rules it breaks. */
function judge(ruleIds: string[]) {
  const verdict = ruleIds.length === 0 ? "consistent" : "contradicts";
  governed.mockResolvedValue({
    status: "assessed",
    provider: "claude",
    value: { schemaVersion: 1, verdict, ruleIds },
    usage: null,
  });
}

async function unsettled(storage: ProjectStorage) {
  const root = storage.paths.repositoryRoot;
  const { entries } = await readAgentMemory(storage, null);
  const rules = await readDeliverableKnowledgeRules(storage, root);
  return [...(await agentMemoryCanonUnchecked(root, entries, rules.ruleSetDigest)).values()];
}

function deliver(
  storage: ProjectStorage,
  itemId: string,
  form: "text" | "subject",
  deliveredAt = NOW,
) {
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: sha256(form),
      agentId,
      adapter: "claude",
      turnDigest: sha256(form),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 10,
      memory: {
        selectedMemoryIds: [itemId],
        loadedMemory: [{ itemId, form, anchors: "none" }],
        omittedMemory: [],
      },
    },
    new Date(deliveredAt),
  );
}

const at = "2026-12-01T09:00:00.000Z";
const dormant = { reason: "unused", sessions: 5, at } as const;
const LONG_AGO = "2026-11-28T11:59:59.000Z";

it("asks about a dormant entry once it wakes, and never again for resting", async () => {
  const storage = await project();
  judge([]);
  await record(storage, { recordedAt: at, dormant });
  expect(await check(storage)).toMatchObject({ calls: 0, due: 0, waiting: 1 });
  // It stays marked as what it is: not checked.
  expect(await unsettled(storage)).toEqual(["not_checked_yet"]);
  await record(storage, { recordedAt: at });
  expect(await check(storage)).toMatchObject({ calls: 1, checked: 1, waiting: 0 });
  await record(storage, { recordedAt: at, dormant });
  await check(storage);
  await record(storage, { recordedAt: at, dormant: null });
  expect(await check(storage)).toMatchObject({ calls: 0, waiting: 0 });
  expect(await unsettled(storage)).toEqual([]);
});

it("releases a dormant entry whose rule is gone, without a question", async () => {
  const storage = await project();
  await addRule(storage);
  judge([ruleId]);
  await record(storage, { recordedAt: at });
  expect(await check(storage)).toMatchObject({ held: 1 });
  judge([]);
  // The rule that is left agreed once the entry was asked about it again.
  await rm(resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${ruleId}.md`));
  await check(storage);
  await record(storage, {
    recordedAt: at,
    dormant,
    heldAgainstCanon: { ruleIds: [ruleId], ruleSetDigest: sha256("old"), checkedAt: at },
  });
  governed.mockClear();
  expect(await check(storage)).toMatchObject({ calls: 0, released: 1, waiting: 0 });
});

it("asks a woken entry about a rule that came while it rested", async () => {
  const storage = await project();
  judge([]);
  await record(storage, { recordedAt: at });
  await check(storage);
  await record(storage, { recordedAt: at, dormant });
  await addRule(storage);
  governed.mockClear();
  expect(await check(storage)).toMatchObject({ calls: 0, waiting: 1 });
  await record(storage, { recordedAt: at });
  expect(await check(storage)).toMatchObject({ calls: 1, checked: 1 });
  expect((await sent(0)).rules.map((rule) => rule.ruleId)).toEqual([addedRule]);
});

it("asks about an old entry once its text reaches a session, and not for a subject line", async () => {
  const storage = await project();
  judge([ruleId]);
  const itemId = await record(storage, { recordedAt: LONG_AGO });
  await record(storage, { subject: "merge/edge", recordedAt: "2026-11-28T12:00:00.000Z" });
  expect(await check(storage)).toMatchObject({ calls: 1, held: 1, waiting: 1 });
  expect((await sent(0)).untrustedEntry.subject).toBe("merge/edge");
  deliver(storage, itemId, "subject");
  expect(await check(storage)).toMatchObject({ calls: 0, waiting: 1 });
  deliver(storage, itemId, "text");
  expect(await check(storage)).toMatchObject({ calls: 1, held: 1, waiting: 0 });
});

it("goes on with an old entry some rules were judged for, or that a rule still holds", async () => {
  const storage = await project();
  judge([]);
  await record(storage, {});
  await check(storage);
  await addRule(storage);
  const later = "2026-12-20T12:00:00.000Z";
  expect(await check(storage, later)).toMatchObject({ calls: 1, waiting: 0 });
  // Held, and its judgment is lost: nothing delivers it, so nothing but a question frees it.
  await record(storage, {
    subject: "merge/held",
    recordedAt: LONG_AGO,
    heldAgainstCanon: { ruleIds: [ruleId], ruleSetDigest: sha256("old"), checkedAt: LONG_AGO },
  });
  expect(await check(storage, later)).toMatchObject({ released: 1, waiting: 0 });
});

it("sends a question with the same words and rules as before the entry waited", async () => {
  const storage = await project();
  await addRule(storage);
  judge([]);
  await record(storage, {});
  await check(storage);
  const fresh = await sent(0);
  const other = await project();
  await addRule(other);
  const itemId = await record(other, { recordedAt: LONG_AGO });
  expect(await check(other)).toMatchObject({ calls: 0, waiting: 1 });
  deliver(other, itemId, "text");
  await check(other);
  expect(await sent(1)).toEqual(fresh);
});

describe("an entry only its agent's session start can give out (ADR-1092)", () => {
  const nowhere = { paths: [], actions: [] };

  it("waits while no session start gives it, and is asked once one gives its text", async () => {
    const storage = await project();
    judge([ruleId]);
    const itemId = await record(storage, { scope: nowhere });
    expect(await check(storage)).toMatchObject({ calls: 0, waiting: 1 });
    // It is delivered marked as what it is.
    expect(await unsettled(storage)).toEqual(["not_checked_yet"]);
    deliver(storage, itemId, "subject");
    expect(await check(storage)).toMatchObject({ calls: 0, waiting: 1 });
    deliver(storage, itemId, "text");
    expect(await check(storage)).toMatchObject({ calls: 1, held: 1, waiting: 0 });
  });

  it("does not wait when a path or an action can bring it", async () => {
    const storage = await project();
    judge([]);
    await record(storage, { subject: "merge/path", scope: { paths: ["src/a.ts"], actions: [] } });
    await record(storage, { subject: "merge/act", scope: { paths: [], actions: ["merge"] } });
    expect(await check(storage)).toMatchObject({ calls: 2, waiting: 0 });
  });

  it("is asked at once while its own agent's starts give such texts, for three days", async () => {
    const storage = await project();
    judge([]);
    const other = `agt_${"b".repeat(24)}`;
    const given = await record(storage, { subject: "merge/given", scope: nowhere });
    await check(storage);
    deliver(storage, given, "text");
    expect(await check(storage)).toMatchObject({ calls: 1, waiting: 0 });
    const edge = "2026-12-04T12:00:00.000Z";
    await record(storage, { subject: "merge/a", scope: nowhere, recordedAt: edge });
    await record(storage, {
      subject: "merge/b",
      scope: nowhere,
      recordedAt: edge,
      agentId: other,
    });
    governed.mockClear();
    expect(await check(storage, edge)).toMatchObject({ calls: 1, waiting: 1 });
    expect((await sent(0)).untrustedEntry.subject).toBe("merge/a");
    const past = "2026-12-04T12:00:00.001Z";
    await record(storage, { subject: "merge/c", scope: nowhere, recordedAt: past });
    expect(await check(storage, past)).toMatchObject({ calls: 0, waiting: 2 });
  });

  it("waits again when its words changed after the session read them", async () => {
    const storage = await project();
    judge([]);
    const itemId = await record(storage, { scope: nowhere });
    const later = "2026-12-06T12:00:00.000Z";
    await check(storage);
    deliver(storage, itemId, "text");
    await record(storage, { scope: nowhere, text: "Merge by squash.", recordedAt: later });
    expect(await check(storage, later)).toMatchObject({ calls: 0, waiting: 1 });
  });
});

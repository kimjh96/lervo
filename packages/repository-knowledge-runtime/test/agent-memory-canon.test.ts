import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import {
  parseAgentMemoryCanonResponse,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentMemoryCanonUnchecked,
  readAgentMemoryCanonState,
} from "../src/agent-memory-canon-state.js";
import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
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

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-canon-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_canon01" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(
    resolve(root, `docs/instructions/generated/${ruleId}.md`),
    "# Squash-merge pull requests\n\nAlways squash-merge.\n",
  );
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
}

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

function context(storage: ProjectStorage) {
  return {
    storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => new Date("2026-12-01T12:00:00.000Z"),
  };
}

function answer(value: unknown) {
  governed.mockResolvedValue(
    value === "deferred"
      ? { status: "deferred", reason: "knowledge_provider_paused" }
      : { status: "assessed", provider: "claude", value, usage: null },
  );
}

describe("agent memory against canon (ADR-0693)", () => {
  it("holds back an entry an owner rule decides differently, once per rule set", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: decision,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    answer({ schemaVersion: 1, verdict: "contradicts", ruleIds: [ruleId] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      held: 1,
    });
    const [held] = (await readAgentMemory(storage, agentId)).entries;
    expect(held?.entry.heldAgainstCanon).toMatchObject({ ruleIds: [ruleId] });
    // The held version itself is not checked again against the same rule set.
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
    });
    expect(governed).toHaveBeenCalledTimes(1);

    // Canon wins: its agent sees it named to supersede, and its text reaches no one.
    const deliverable = [{ ...held!, entry: held!.entry }];
    expect(
      selectAgentMemoryAtStart({
        entries: deliverable,
        states: new Map(),
        conversationId: null,
        characterLimit: 2000,
      }).text,
    ).toContain("(held: owner rule rule_11111111 decides differently; supersede it)");
    expect(
      selectAgentMemoryForAction({
        entries: deliverable,
        states: new Map(),
        trigger: { kind: "action", action: "merge" },
        delivered: {},
        characterLimit: 1500,
      }),
    ).toMatchObject({ text: "", omittedMemory: [{ reason: "against_canon" }] });
  });

  it("changes nothing for a consistent entry, or a check that could not finish", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: decision,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    answer("deferred");
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      deferred: true,
    });
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      held: 0,
    });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.version).toBe(1);
  });

  it("reads only a verdict that names the rules it was given", () => {
    const given = new Set([ruleId]);
    expect(
      parseAgentMemoryCanonResponse(
        { schemaVersion: 1, verdict: "consistent", ruleIds: [] },
        given,
      ),
    ).toEqual({ verdict: "consistent" });
    for (const invalid of [
      { schemaVersion: 1, verdict: "contradicts", ruleIds: [] },
      { schemaVersion: 1, verdict: "contradicts", ruleIds: [`rule_${"2".repeat(24)}`] },
      { schemaVersion: 1, verdict: "consistent", ruleIds: [ruleId] },
      { schemaVersion: 1, verdict: "unsure", ruleIds: [] },
    ])
      expect(() => parseAgentMemoryCanonResponse(invalid, given)).toThrow(TypeError);
  });
});

const verified = async () => ({ verdict: "verified" as const });

/** The rule-set digest the check used, read back from what it left unsettled. */
async function unsettled(storage: ProjectStorage) {
  const entries = (await readAgentMemory(storage, null)).entries;
  const { readDeliverableKnowledgeRules } = await import("../src/knowledge-store-reads.js");
  const rules = await readDeliverableKnowledgeRules(storage, storage.paths.repositoryRoot);
  return agentMemoryCanonUnchecked(storage.paths.repositoryRoot, entries, rules.ruleSetDigest);
}

describe("agent memory against canon, when a check cannot settle (ADR-0693)", () => {
  it("records a failed check, backs it off, and lets the next entry be checked", async () => {
    const storage = await project();
    for (const subject of ["merge/a", "merge/b", "merge/c"])
      await recordAgentMemory(storage, {
        entry: { ...decision, subject },
        checkEvidence: verified,
      });
    expect([...(await unsettled(storage)).values()]).toEqual([
      "not_checked_yet",
      "not_checked_yet",
      "not_checked_yet",
    ]);
    governed.mockResolvedValue({ status: "failed" } as never);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 2,
    });
    expect([...(await unsettled(storage)).values()].sort()).toEqual([
      "check_failed",
      "check_failed",
      "not_checked_yet",
    ]);
    // The two that failed wait their retry; the third is checked now instead of starving.
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      failed: 0,
    });
    expect(governed).toHaveBeenCalledTimes(3);
  });

  it("never writes a hold over a version the agent recorded during the check", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    const newer = { ...decision, text: "Squash-merge pull requests." };
    governed.mockImplementation(async () => {
      await recordAgentMemory(storage, { entry: newer, checkEvidence: verified });
      return {
        status: "assessed",
        provider: "claude",
        value: { schemaVersion: 1, verdict: "contradicts", ruleIds: [ruleId] },
        usage: null,
      } as never;
    });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      // Superseded, so not counted as checked: the newer version is checked on its own.
      checked: 0,
      held: 0,
    });
    const [current] = (await readAgentMemory(storage, agentId)).entries;
    expect(current?.entry).toMatchObject({ text: newer.text });
    expect(current?.entry.heldAgainstCanon ?? null).toBeNull();
  });

  it("keeps a hold when the agent records the same text again", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer({ schemaVersion: 1, verdict: "contradicts", ruleIds: [ruleId] });
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(
      await recordAgentMemory(storage, {
        entry: { ...decision, recordedAt: "2026-12-01T13:00:00.000Z" },
        checkEvidence: verified,
      }),
    ).toMatchObject({ outcome: "unchanged" });
    expect(
      (await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon,
    ).toMatchObject({ ruleIds: [ruleId] });
  });

  it("settles nothing on a consistent verdict when a rule alone is past the cap", async () => {
    const storage = await project();
    await writeFile(
      resolve(
        storage.paths.repositoryRoot,
        `docs/instructions/generated/rule_${"2".repeat(24)}.md`,
      ),
      `# A long rule\n\n${"Keep every line short. ".repeat(1_200)}\n`,
    );
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 1,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_over_cap"]);
  });

  it("checks a rule set past the cap in parts, and settles only when every part agrees (ADR-0852)", async () => {
    const storage = await project();
    const second = `rule_${"2".repeat(24)}`;
    // Each rule fits one call; together they do not, so the check sends two parts.
    for (const id of [ruleId, second])
      await writeFile(
        resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
        `# Rule ${id}\n\n${"Keep every line short. ".repeat(600)}\n`,
      );
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    governed
      .mockResolvedValueOnce({
        status: "assessed",
        provider: "claude",
        value: { schemaVersion: 1, verdict: "consistent", ruleIds: [] },
        usage: null,
      })
      .mockResolvedValueOnce({
        status: "assessed",
        provider: "claude",
        value: { schemaVersion: 1, verdict: "contradicts", ruleIds: [second] },
        usage: null,
      });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      held: 1,
      failed: 0,
    });
    const calls = governed.mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2);
    // Each part is its own call with its own rules, and no rule is sent twice.
    expect(new Set(calls.map((input) => input.call.captureId)).size).toBe(2);
    const sent = await Promise.all(
      calls.map(async (input) =>
        ((await input.request()) as unknown as { rules: { ruleId: string }[] }).rules.map(
          (rule) => rule.ruleId,
        ),
      ),
    );
    expect(sent).toEqual([[ruleId], [second]]);
    expect(
      (await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon,
    ).toMatchObject({ ruleIds: [second] });
  });

  it("settles a rule set past the cap as consistent when every part says so (ADR-0852)", async () => {
    const storage = await project();
    for (const id of [ruleId, `rule_${"2".repeat(24)}`])
      await writeFile(
        resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
        `# Rule ${id}\n\n${"Keep every line short. ".repeat(600)}\n`,
      );
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      held: 0,
      failed: 0,
    });
    expect(governed).toHaveBeenCalledTimes(2);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  async function twoParts(storage: ProjectStorage): Promise<string> {
    const second = `rule_${"2".repeat(24)}`;
    for (const id of [ruleId, second])
      await writeFile(
        resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
        `# Rule ${id}\n\n${"Keep every line short. ".repeat(600)}\n`,
      );
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    return second;
  }

  const consistent = {
    status: "assessed" as const,
    provider: "claude" as const,
    value: { schemaVersion: 1, verdict: "consistent", ruleIds: [] },
    usage: null,
  };
  const deferred = { status: "deferred" as const, reason: "knowledge_provider_paused" as const };

  async function sentRules(index: number): Promise<string[]> {
    const input = governed.mock.calls[index]?.[0];
    if (input === undefined) throw new Error(`no call ${index}`);
    return ((await input.request()) as unknown as { rules: { ruleId: string }[] }).rules.map(
      (rule) => rule.ruleId,
    );
  }

  it("resumes a check deferred on a later part there, without asking the answered parts again (ADR-0852)", async () => {
    const storage = await project();
    const second = await twoParts(storage);
    governed.mockResolvedValueOnce(consistent).mockResolvedValueOnce(deferred);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      deferred: true,
    });
    governed.mockResolvedValue(consistent);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      failed: 0,
    });
    // The next cycle asks only the part that was deferred, under the same call identity.
    expect(governed).toHaveBeenCalledTimes(3);
    expect(await sentRules(2)).toEqual([second]);
    expect(governed.mock.calls[2]?.[0].call.captureId).toBe(
      governed.mock.calls[1]?.[0].call.captureId,
    );
    const state = resolve(
      storage.paths.repositoryRoot,
      ".lervo/state/knowledge/agent-memory/canon-checks.json",
    );
    const kept = JSON.parse(await readFile(state, "utf8")) as { answered: object };
    expect(kept.answered).toEqual({});
  });

  it("starts a deferred check over when the rules are split differently (ADR-0852)", async () => {
    const storage = await project();
    await twoParts(storage);
    governed.mockResolvedValueOnce(consistent).mockResolvedValueOnce(deferred);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    const state = resolve(
      storage.paths.repositoryRoot,
      ".lervo/state/knowledge/agent-memory/canon-checks.json",
    );
    const kept = JSON.parse(await readFile(state, "utf8")) as {
      answered: Record<string, { partsDigest: string; parts: number }>;
    };
    const entries = Object.values(kept.answered);
    expect(entries).toEqual([{ partsDigest: expect.any(String), parts: 1 }]);
    for (const entry of entries) entry.partsDigest = "another split";
    await writeFile(state, JSON.stringify(kept));
    governed.mockResolvedValue(consistent);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(governed).toHaveBeenCalledTimes(4);
    expect(await sentRules(2)).toEqual([ruleId]);
  });

  it("refuses a part's answer that names a rule from another part (ADR-0852)", async () => {
    const storage = await project();
    await twoParts(storage);
    governed.mockResolvedValueOnce(consistent).mockResolvedValueOnce({
      ...consistent,
      value: { schemaVersion: 1, verdict: "contradicts", ruleIds: [ruleId] },
    });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      held: 0,
      failed: 1,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["check_failed"]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon).toBe(
      undefined,
    );
  });

  it("reports a check record it cannot read, and keeps only today's keys", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    const state = resolve(root, ".lervo/state/knowledge/agent-memory/canon-checks.json");
    await mkdir(resolve(state, ".."), { recursive: true });
    await writeFile(state, "{ not json");
    // A record that exists but does not read is never taken for an empty one.
    expect([...(await unsettled(storage)).values()]).toEqual(["state_unreadable"]);
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
    });
    expect([...(await unsettled(storage)).values()]).toEqual([]);
    // A new text checks again, and the old text's key is dropped from the record.
    await recordAgentMemory(storage, {
      entry: { ...decision, text: "Merge with a merge commit, always." },
      checkEvidence: verified,
    });
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    const kept = JSON.parse(await readFile(state, "utf8")) as { checked: Record<string, string> };
    expect(Object.keys(kept.checked)).toHaveLength(1);
  });

  it("settles nothing, and prunes nothing, while an owner rule cannot be read", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    const state = resolve(root, ".lervo/state/knowledge/agent-memory/canon-checks.json");
    const keys = async () =>
      Object.keys((JSON.parse(await readFile(state, "utf8")) as { checked: object }).checked);
    const [earlier] = await keys();
    // The agent records new text, so the earlier text's key is no longer current.
    await recordAgentMemory(storage, {
      entry: { ...decision, text: "Merge with a merge commit, always." },
      checkEvidence: verified,
    });
    // A rule file with no title line does not read as a rule.
    await writeFile(
      resolve(root, `docs/instructions/generated/rule_${"3".repeat(24)}.md`),
      "no title here\n",
    );
    answer({ schemaVersion: 1, verdict: "consistent", ruleIds: [] });
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 1,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_unreadable"]);
    // Nothing is pruned while a rule cannot be read: the earlier key is still there.
    expect(earlier).toBeDefined();
    expect(await keys()).toContain(earlier);
  });
});

// pli_4f49fe22 (Orin, R6-R8): the record of checks stays readable across the parts change, and a
// malformed resume point is never taken for one.
describe("the record of checks against canon", () => {
  async function recorded(value: unknown) {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-canon-state-"));
    roots.push(root);
    const directory = resolve(root, ".lervo/state/knowledge/agent-memory");
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, "canon-checks.json"), JSON.stringify(value));
    return readAgentMemoryCanonState(root);
  }
  const before = { schemaVersion: 2, checked: { a: "consistent" }, failed: {} };
  const resumed = { partsDigest: "split", parts: 1 };

  it("reads a record written before parts resumed, with nothing answered", async () => {
    expect(await recorded(before)).toEqual({ checked: before.checked, failed: {}, answered: {} });
    expect(await recorded({ ...before, answered: { a: resumed } })).not.toHaveProperty(
      "unreadable",
    );
  });

  it("reads a record with a malformed resume point as unreadable", async () => {
    for (const answered of [
      null,
      { a: { partsDigest: "split", parts: 0 } },
      { a: { partsDigest: "split", parts: 1.5 } },
      { a: { parts: 1 } },
      { a: null },
    ])
      expect(await recorded({ ...before, answered })).toMatchObject({ unreadable: true });
  });
});

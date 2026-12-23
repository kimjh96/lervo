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
  AGENT_MEMORY_CANON_ENTRIES,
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

/** A response that gives the call's first entry this verdict. */
const one = (verdict: string, ruleIds: string[]) => ({
  schemaVersion: 2,
  verdicts: [{ entry: 1, verdict, ruleIds }],
});

interface Sent {
  untrustedEntries: { entry: number; kind: string; subject: string }[];
  rules: { ruleId: string; text: string }[];
}
/** What call `index` asked. */
async function sent(index: number): Promise<Sent> {
  const input = governed.mock.calls[index]?.[0];
  if (input === undefined) throw new Error(`no call ${index}`);
  return (await input.request()) as unknown as Sent;
}

/** Answers every call by judging each entry it carries; `null` leaves that entry unanswered. */
function judge(verdictOf: (subject: string) => string[] | null) {
  governed.mockImplementation(async (input) => {
    const { untrustedEntries } = (await input.request()) as unknown as Sent;
    const verdicts = untrustedEntries.flatMap(({ entry, subject }) => {
      const ruleIds = verdictOf(subject);
      if (ruleIds === null) return [];
      return [{ entry, verdict: ruleIds.length === 0 ? "consistent" : "contradicts", ruleIds }];
    });
    return {
      status: "assessed",
      provider: "claude",
      value: { schemaVersion: 2, verdicts },
      usage: null,
    };
  });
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
    answer(one("contradicts", [ruleId]));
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
    answer(one("consistent", []));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      held: 0,
    });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.version).toBe(1);
  });

  it("reads a verdict for each entry, and leaves one it did not judge unjudged", () => {
    const given = new Set([ruleId]);
    const read = (verdicts: unknown[], count = 1) =>
      parseAgentMemoryCanonResponse({ schemaVersion: 2, verdicts }, count, given);
    const agrees = { entry: 1, verdict: "consistent", ruleIds: [] };
    const breaks = { entry: 2, verdict: "contradicts", ruleIds: [ruleId] };
    expect(read([breaks, agrees], 3)).toEqual([
      { verdict: "consistent" },
      { verdict: "contradicts", ruleIds: [ruleId] },
      null,
    ]);
    // Two answers for one entry settle nothing, even when they agree.
    expect(read([agrees, agrees])).toEqual([null]);
    for (const invalid of [
      { entry: 1, verdict: "contradicts", ruleIds: [] },
      { entry: 1, verdict: "contradicts", ruleIds: [`rule_${"2".repeat(24)}`] },
      { entry: 1, verdict: "contradicts", ruleIds: [ruleId, ruleId] },
      { entry: 1, verdict: "consistent", ruleIds: [ruleId] },
      { entry: 1, verdict: "unsure", ruleIds: [] },
    ])
      expect(read([invalid, breaks], 2)).toEqual([
        null,
        { verdict: "contradicts", ruleIds: [ruleId] },
      ]);
    // A response for entries that were not given judges nothing at all.
    for (const entry of [0, 2, 1.5, "1"])
      expect(() => read([{ ...agrees, entry }])).toThrow(TypeError);
    expect(() => read([null])).toThrow(TypeError);
    expect(() =>
      parseAgentMemoryCanonResponse({ schemaVersion: 1, verdicts: [agrees] }, 1, given),
    ).toThrow(TypeError);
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
    const record = (subject: string) =>
      recordAgentMemory(storage, { entry: { ...decision, subject }, checkEvidence: verified });
    await record("merge/a");
    await record("merge/b");
    expect([...(await unsettled(storage)).values()]).toEqual([
      "not_checked_yet",
      "not_checked_yet",
    ]);
    governed.mockResolvedValue({ status: "failed" } as never);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 2,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["check_failed", "check_failed"]);
    // The two that failed wait their retry; a third is checked now instead of starving.
    await record("merge/c");
    judge(() => []);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      failed: 0,
    });
    expect((await sent(1)).untrustedEntries.map((entry) => entry.subject)).toEqual(["merge/c"]);
    expect(governed).toHaveBeenCalledTimes(2);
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
        value: one("contradicts", [ruleId]),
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
    answer(one("contradicts", [ruleId]));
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
    answer(one("consistent", []));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 0,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_over_cap"]);
    // The rules that fit were answered, so they are not asked again every cycle.
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(governed).toHaveBeenCalledTimes(1);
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
        value: one("consistent", []),
        usage: null,
      })
      .mockResolvedValueOnce({
        status: "assessed",
        provider: "claude",
        value: one("contradicts", [second]),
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
    answer(one("consistent", []));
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
    value: one("consistent", []),
    usage: null,
  };
  const deferred = { status: "deferred" as const, reason: "knowledge_provider_paused" as const };

  const sentRules = async (index: number) => (await sent(index)).rules.map((rule) => rule.ruleId);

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
  });

  it("refuses a part's answer that names a rule from another part (ADR-0852)", async () => {
    const storage = await project();
    await twoParts(storage);
    governed.mockResolvedValueOnce(consistent).mockResolvedValueOnce({
      ...consistent,
      value: one("contradicts", [ruleId]),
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
    answer(one("consistent", []));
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
    const kept = JSON.parse(await readFile(state, "utf8")) as { judged: object };
    expect(Object.keys(kept.judged)).toHaveLength(1);
  });

  it("settles nothing, and prunes nothing, while an owner rule cannot be read", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer(one("consistent", []));
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    const state = resolve(root, ".lervo/state/knowledge/agent-memory/canon-checks.json");
    const keys = async () =>
      Object.keys((JSON.parse(await readFile(state, "utf8")) as { judged: object }).judged);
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
    answer(one("consistent", []));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 0,
      failed: 0,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_unreadable"]);
    // Nothing is pruned while a rule cannot be read: the earlier key is still there.
    expect(earlier).toBeDefined();
    expect(await keys()).toContain(earlier);
  });
});

describe("what the check against canon asks (ADR-0693)", () => {
  const second = `rule_${"2".repeat(24)}`;
  const writeRule = (storage: ProjectStorage, id: string, text: string) =>
    writeFile(
      resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
      `# Rule ${id}\n\n${text}\n`,
    );
  const record = (storage: ProjectStorage, entry: Partial<AgentMemoryEntry>) =>
    recordAgentMemory(storage, { entry: { ...decision, ...entry }, checkEvidence: verified });
  const subjects = async (index: number) =>
    (await sent(index)).untrustedEntries.map((entry) => entry.subject);

  it("checks an entry of every kind, and marks each until it is checked", async () => {
    const storage = await project();
    const kinds = ["result", "decision", "feedback"] as const;
    const evidence = [{ kind: "commit" as const, sha: "a".repeat(40) }];
    for (const kind of kinds)
      await record(storage, {
        kind,
        subject: `merge/${kind}`,
        source: { ...decision.source, evidence },
      });
    expect([...(await unsettled(storage)).values()]).toEqual(kinds.map(() => "not_checked_yet"));
    judge((subject) => (subject === "merge/result" ? [ruleId] : []));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 3,
      held: 1,
    });
    expect(governed).toHaveBeenCalledTimes(1);
    const held = (await readAgentMemory(storage, agentId)).entries.filter(
      (stored) => (stored.entry.heldAgainstCanon ?? null) !== null,
    );
    expect(held.map((stored) => stored.entry.kind)).toEqual(["result"]);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  it("settles the entries a response judged, and fails only the one it left out", async () => {
    const storage = await project();
    for (const subject of ["merge/a", "merge/b", "merge/c"]) await record(storage, { subject });
    judge((subject) => (subject === "merge/b" ? null : []));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 2,
      failed: 1,
    });
    const left = await unsettled(storage);
    const entries = (await readAgentMemory(storage, null)).entries;
    expect(entries.map((stored) => [stored.entry.subject, left.get(stored.itemId)]).sort()).toEqual(
      [
        ["merge/a", undefined],
        ["merge/b", "check_failed"],
        ["merge/c", undefined],
      ],
    );
  });

  it("asks only about the rule that changed", async () => {
    const storage = await project();
    await writeRule(storage, second, "Name the branch after the work.");
    await record(storage, {});
    judge(() => []);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect((await sent(0)).rules.map((rule) => rule.ruleId)).toEqual([ruleId, second]);
    await writeRule(storage, second, "Name the branch after its agent.");
    expect([...(await unsettled(storage)).values()]).toEqual(["not_checked_yet"]);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
    });
    expect((await sent(1)).rules).toMatchObject([
      { ruleId: second, text: expect.stringContaining("after its agent") },
    ]);
    expect(governed).toHaveBeenCalledTimes(2);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  it("releases an entry without a call once the rule that held it is gone", async () => {
    const storage = await project();
    await record(storage, {});
    // Every other rule was agreed with first, so only the hold is left when its rule goes.
    judge(() => []);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    await writeRule(storage, second, "Never merge with a merge commit.");
    judge(() => [second]);
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      held: 1,
    });
    await rm(resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${second}.md`));
    expect(await checkAgentMemoryAgainstCanon(context(storage), storage)).toMatchObject({
      checked: 1,
      released: 1,
    });
    expect(governed).toHaveBeenCalledTimes(2);
    expect(
      (await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon ?? null,
    ).toBeNull();
  });

  it("asks a failed batch again in halves, so one entry cannot hold the others back", async () => {
    const storage = await project();
    const total = AGENT_MEMORY_CANON_ENTRIES;
    for (let index = 0; index < total; index += 1)
      await record(storage, { subject: `merge/s${index}` });
    governed.mockResolvedValue({ status: "failed" } as never);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(await subjects(0)).toHaveLength(total);
    judge(() => []);
    const later = { ...context(storage), now: () => new Date("2026-12-01T12:10:00.000Z") };
    expect(await checkAgentMemoryAgainstCanon(later, storage)).toMatchObject({ checked: total });
    expect(await subjects(1)).toHaveLength(total / 2);
    expect(await subjects(2)).toHaveLength(total / 2);
    expect(governed).toHaveBeenCalledTimes(3);
  });

  it("asks about a dormant entry after the ones that reach an agent", async () => {
    const storage = await project();
    const total = AGENT_MEMORY_CANON_ENTRIES;
    await record(storage, {
      subject: "merge/asleep",
      recordedAt: "2026-12-01T11:00:00.000Z",
      dormant: { reason: "unused", sessions: 5, at: "2026-12-01T11:00:00.000Z" },
    });
    for (let index = 0; index < total; index += 1)
      await record(storage, { subject: `merge/s${index}` });
    judge(() => []);
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(await subjects(0)).not.toContain("merge/asleep");
    expect(await subjects(1)).toEqual(["merge/asleep"]);
  });
});

// pli_4f49fe22 (Orin, R6-R8): a record of checks an older Lervo wrote stays readable, and a
// malformed one is never taken for an empty one.
describe("the record of checks against canon", () => {
  async function recorded(value: unknown) {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-canon-state-"));
    roots.push(root);
    const directory = resolve(root, ".lervo/state/knowledge/agent-memory");
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, "canon-checks.json"), JSON.stringify(value));
    return readAgentMemoryCanonState(root);
  }
  const nothing = { judged: {}, failed: {}, sets: {}, rules: null };
  const current = {
    schemaVersion: 3,
    judged: { a: { with: "s" } },
    failed: {},
    sets: { s: ["r"] },
    rules: { digest: "d", keys: ["r"], gap: null },
  };

  it("reads a record by whole rule sets as nothing judged yet", async () => {
    for (const schemaVersion of [1, 2])
      expect(await recorded({ schemaVersion, checked: { a: "consistent" }, failed: {} })).toEqual(
        nothing,
      );
  });

  it("reads its own record, and a malformed or newer one as unreadable", async () => {
    const { schemaVersion: _version, ...state } = current;
    expect(await recorded(current)).toEqual(state);
    for (const wrong of [
      { schemaVersion: 4 },
      { judged: { a: { with: "missing" } } },
      { judged: { a: null } },
      { judged: { a: { with: "s", against: [1] } } },
      { sets: { s: "r" } },
      { failed: { a: { attempts: 1.5, retryAt: "2026-12-01T12:00:00.000Z" } } },
      { rules: { digest: "d", keys: ["r"], gap: "other" } },
    ])
      expect(await recorded({ ...current, ...wrong })).toMatchObject({ unreadable: true });
  });
});

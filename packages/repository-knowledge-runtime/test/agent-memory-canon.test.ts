import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  parseAgentMemoryCanonResponse,
  PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS,
  selectAgentMemoryAtStart,
  selectAgentMemoryForAction,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentMemoryCanonUnchecked,
  readAgentMemoryCanonState,
} from "../src/agent-memory-canon-state.js";
import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { writeOwnerKnowledgeRule } from "../src/index.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { activateEventWriter } from "./knowledge-store-checkout-fixture.js";
import { migrateRulesToStore } from "./rule-store-fixture.js";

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

/** A pass whose waits between calls end at once. */
const check = (storage: ProjectStorage) =>
  checkAgentMemoryAgainstCanon(context(storage), storage, async () => undefined);

const one = (verdict: string, ruleIds: string[]) => ({ schemaVersion: 1, verdict, ruleIds });

interface Sent {
  untrustedEntry: { kind: string; subject: string };
  rules: { ruleId: string; text: string }[];
}
/** The rules a call carries, which stand in its shared context after one line of words. */
const sharedRules = (sharedContext: string | undefined) =>
  JSON.parse(sharedContext!.slice(sharedContext!.indexOf("\n") + 1)) as Sent["rules"];

/** What call `index` asked. */
async function sent(index: number): Promise<Sent> {
  const input = governed.mock.calls[index]?.[0];
  if (input === undefined) throw new Error(`no call ${index}`);
  const request = (await input.request()) as unknown as Omit<Sent, "rules">;
  return { ...request, rules: sharedRules(input.sharedContext) };
}

const subject = async (index: number) => (await sent(index)).untrustedEntry.subject;

/** Answers every call by its entry's subject, with the rules it breaks. */
function judge(ruleIdsOf: (subject: string) => string[]) {
  governed.mockImplementation(async (input) => {
    const { untrustedEntry } = (await input.request()) as unknown as Sent;
    const ruleIds = ruleIdsOf(untrustedEntry.subject);
    const value = one(ruleIds.length === 0 ? "consistent" : "contradicts", ruleIds);
    return { status: "assessed", provider: "claude", value, usage: null };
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
    expect(await check(storage)).toMatchObject({
      checked: 1,
      held: 1,
    });
    const [held] = (await readAgentMemory(storage, agentId)).entries;
    expect(held?.entry.heldAgainstCanon).toMatchObject({ ruleIds: [ruleId] });
    // What its words rest on is still compared with when they were written (ADR-1087).
    expect(held?.entry.writtenAt).toBe(decision.recordedAt);
    // The held version itself is not checked again against the same rule set.
    expect(await check(storage)).toMatchObject({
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
        given: { delivered: {}, before: {} },
        characterLimit: 1500,
        aboveCharacterLimit: 1500,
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
    expect(await check(storage)).toMatchObject({
      checked: 0,
      ended: "deferred",
    });
    answer(one("consistent", []));
    expect(await check(storage)).toMatchObject({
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
    const record = (subject: string) =>
      recordAgentMemory(storage, { entry: { ...decision, subject }, checkEvidence: verified });
    await record("merge/a");
    await record("merge/b");
    expect([...(await unsettled(storage)).values()]).toEqual([
      "not_checked_yet",
      "not_checked_yet",
    ]);
    governed.mockResolvedValue({ status: "failed" } as never);
    expect(await check(storage)).toMatchObject({
      checked: 0,
      failed: 2,
    });
    expect(governed).toHaveBeenCalledTimes(2);
    expect([...(await unsettled(storage)).values()]).toEqual(["check_failed", "check_failed"]);
    // The two that failed wait their retry; a third is checked now instead of starving.
    await record("merge/c");
    judge(() => []);
    expect(await check(storage)).toMatchObject({
      checked: 1,
      failed: 0,
    });
    expect(await subject(2)).toBe("merge/c");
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
        value: one("contradicts", [ruleId]),
        usage: null,
      } as never;
    });
    expect(await check(storage)).toMatchObject({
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
    await check(storage);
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
    expect(await check(storage)).toMatchObject({
      checked: 0,
      failed: 0,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_over_cap"]);
    // The rules that fit were answered, so they are not asked again every cycle.
    await check(storage);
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
    expect(await check(storage)).toMatchObject({
      checked: 1,
      held: 1,
      failed: 0,
    });
    const calls = governed.mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2);
    // Each part is its own call with its own rules, and no rule is sent twice.
    expect(new Set(calls.map((input) => input.call.captureId)).size).toBe(2);
    const parts = calls.map((input) => sharedRules(input.sharedContext).map((rule) => rule.ruleId));
    expect(parts).toEqual([[ruleId], [second]]);
    expect(
      (await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon,
    ).toMatchObject({ ruleIds: [second] });
  });

  it("cuts many short rules by the length a call sends, so none is refused (ADR-1092)", async () => {
    const storage = await project();
    const ids = Array.from({ length: 180 }, (_, at) => `rule_${String(at).padStart(24, "0")}`);
    for (const id of ids)
      await writeFile(
        resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
        `# Never do ${id}\n\n${'Say "no".\n'.repeat(8)}\n`,
      );
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer(one("consistent", []));
    expect(await check(storage)).toMatchObject({ checked: 1, failed: 0 });
    const shared = governed.mock.calls.map(([input]) => input.sharedContext!);
    expect(shared.length).toBeGreaterThan(1);
    for (const text of shared)
      expect(text.length).toBeLessThanOrEqual(PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS);
    const asked = shared.flatMap((text) => sharedRules(text).map((rule) => rule.ruleId));
    expect(asked.sort()).toEqual([...ids, ruleId].sort());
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
    expect(await check(storage)).toMatchObject({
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
    expect(await check(storage)).toMatchObject({
      checked: 0,
      ended: "deferred",
    });
    governed.mockResolvedValue(consistent);
    expect(await check(storage)).toMatchObject({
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
    expect(await check(storage)).toMatchObject({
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
    expect(await check(storage)).toMatchObject({
      checked: 1,
    });
    expect([...(await unsettled(storage)).values()]).toEqual([]);
    // A new text checks again, and the old text's key is dropped from the record.
    await recordAgentMemory(storage, {
      entry: { ...decision, text: "Merge with a merge commit, always." },
      checkEvidence: verified,
    });
    await check(storage);
    const kept = JSON.parse(await readFile(state, "utf8")) as { judged: object };
    expect(Object.keys(kept.judged)).toHaveLength(1);
  });

  it("settles nothing, and drops an earlier text, while an owner rule cannot be read", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await recordAgentMemory(storage, { entry: decision, checkEvidence: verified });
    answer(one("consistent", []));
    await check(storage);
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
    expect(await check(storage)).toMatchObject({
      checked: 0,
      failed: 0,
    });
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_unreadable"]);
    // The entries read well, so the earlier text's key goes as in any other cycle.
    expect(earlier).toBeDefined();
    expect(await keys()).toHaveLength(1);
    expect(await keys()).not.toContain(earlier);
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
    expect(await check(storage)).toMatchObject({
      checked: 3,
      held: 1,
    });
    // Each entry is asked about alone.
    expect(governed).toHaveBeenCalledTimes(3);
    const held = (await readAgentMemory(storage, agentId)).entries.filter(
      (stored) => (stored.entry.heldAgainstCanon ?? null) !== null,
    );
    expect(held.map((stored) => stored.entry.kind)).toEqual(["result"]);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  it("asks only about the rule that changed", async () => {
    const storage = await project();
    await writeRule(storage, second, "Name the branch after the work.");
    await record(storage, {});
    judge(() => []);
    await check(storage);
    expect((await sent(0)).rules.map((rule) => rule.ruleId)).toEqual([ruleId, second]);
    await writeRule(storage, second, "Name the branch after its agent.");
    expect([...(await unsettled(storage)).values()]).toEqual(["not_checked_yet"]);
    expect(await check(storage)).toMatchObject({
      checked: 1,
    });
    expect((await sent(1)).rules).toMatchObject([
      { ruleId: second, text: expect.stringContaining("after its agent") },
    ]);
    expect(governed).toHaveBeenCalledTimes(2);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  it("asks with the sentences a later rule replaced, so no entry is held for one of them", async () => {
    const storage = await project();
    const home = resolve(storage.paths.repositoryRoot, "user-state");
    const text = "# Squash-merge pull requests\n\nAlways squash-merge. Name the reviewer.\n";
    await activateEventWriter(storage.paths.repositoryRoot);
    await migrateRulesToStore(storage.paths.repositoryRoot, new Map([[ruleId, text]]), home);
    const store = await openKnowledgeStoreStorage(storage.paths.repositoryRoot, { home });
    opened.push(store);
    const later = `rule_${"2".repeat(24)}`;
    await writeOwnerKnowledgeRule(store, {
      statementId: "kinstruction_later",
      ruleId: later,
      text: "# Merge commits\n\nMerge with a merge commit.\n",
      supersedes: [],
      checkedReplacedParts: [
        {
          ruleId,
          olderContentHash: sha256(text),
          sentences: ["Always squash-merge."],
          checkRef: sha256("a check"),
        },
      ],
    });
    await recordAgentMemory(store, {
      entry: decision,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    answer(one("consistent", []));
    await checkAgentMemoryAgainstCanon(context(storage), store, async () => undefined);
    const older = (await sent(0)).rules.find((entry) => entry.ruleId === ruleId);
    expect(older!.text.startsWith(text)).toBe(true);
    expect(older!.text.slice(text.length)).toContain(later);
    expect(older!.text.slice(text.length)).toContain("Always squash-merge.");
  });

  it("releases an entry without a call once the rule that held it is gone", async () => {
    const storage = await project();
    await record(storage, {});
    // Every other rule was agreed with first, so only the hold is left when its rule goes.
    judge(() => []);
    await check(storage);
    await writeRule(storage, second, "Never merge with a merge commit.");
    judge(() => [second]);
    expect(await check(storage)).toMatchObject({
      held: 1,
    });
    await rm(resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${second}.md`));
    expect(await check(storage)).toMatchObject({
      checked: 1,
      released: 1,
    });
    expect(governed).toHaveBeenCalledTimes(2);
    expect(
      (await readAgentMemory(storage, agentId)).entries[0]?.entry.heldAgainstCanon ?? null,
    ).toBeNull();
  });

  const holds = async (storage: ProjectStorage) =>
    (await readAgentMemory(storage, agentId)).entries.map(
      (stored) => stored.entry.heldAgainstCanon?.ruleIds ?? null,
    );

  it("asks again, marked until then, once the rule that held an entry comes back", async () => {
    const storage = await project();
    await record(storage, {});
    judge(() => []);
    await check(storage);
    await writeRule(storage, second, "Never merge with a merge commit.");
    judge(() => [second]);
    await check(storage);
    await rm(resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${second}.md`));
    await check(storage);
    expect(await holds(storage)).toEqual([null]);
    await writeRule(storage, second, "Never merge with a merge commit.");
    answer("deferred");
    await check(storage);
    expect([...(await unsettled(storage)).values()]).toEqual(["not_checked_yet"]);
    judge(() => [second]);
    expect(await check(storage)).toMatchObject({
      held: 1,
    });
    expect(await holds(storage)).toEqual([[second]]);
  });

  it("holds entries again, and keeps what agreed, after a cycle that read no rule", async () => {
    const storage = await project();
    for (const name of ["a", "b", "c"]) await record(storage, { subject: `merge/${name}` });
    judge((name) => (name === "merge/a" ? [] : [ruleId]));
    await check(storage);
    const folder = resolve(storage.paths.repositoryRoot, "docs/instructions/generated");
    await rename(folder, `${folder}.away`);
    await check(storage);
    expect(await holds(storage)).toEqual([null, null, null]);
    await rename(`${folder}.away`, folder);
    expect(await check(storage)).toMatchObject({
      held: 2,
    });
    // The entry that agreed is not asked about again.
    expect(governed).toHaveBeenCalledTimes(5);
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  });

  it.each(["during", "after"])(
    "asks again when the agent wrote the same text back %s the check",
    async (when) => {
      const storage = await project();
      await record(storage, {});
      const rewrite = async () => {
        await record(storage, { text: "Something else.", recordedAt: "2026-12-01T12:30:00.000Z" });
        await record(storage, { recordedAt: "2026-12-01T12:31:00.000Z" });
      };
      judge(() => [ruleId]);
      if (when === "during")
        governed.mockImplementationOnce(async () => {
          await rewrite();
          const value = one("contradicts", [ruleId]);
          return { status: "assessed", provider: "claude", value, usage: null };
        });
      await check(storage);
      if (when === "after") await rewrite();
      expect(await holds(storage)).toEqual([null]);
      expect([...(await unsettled(storage)).values()]).toEqual(["not_checked_yet"]);
      await check(storage);
      expect(await holds(storage)).toEqual([[ruleId]]);
    },
  );

  it("records only rules in force, once for entries judged against the same ones", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    await record(storage, { subject: "merge/a" });
    judge(() => []);
    await check(storage);
    await writeRule(storage, second, "Name the branch after the work.");
    await record(storage, { subject: "merge/b" });
    // Only one of the two is brought up to date before the added rule changes.
    governed.mockImplementationOnce(async () => ({
      status: "assessed",
      provider: "claude",
      value: one("consistent", []),
      usage: null,
    }));
    governed.mockResolvedValueOnce({ status: "deferred", reason: "knowledge_provider_paused" });
    await check(storage);
    expect(Object.keys((await readAgentMemoryCanonState(root)).sets)).toHaveLength(2);
    await writeRule(storage, second, "Name the branch after its agent.");
    answer("deferred");
    await check(storage);
    const state = await readAgentMemoryCanonState(root);
    expect(Object.values(state.sets)).toHaveLength(1);
    expect(state.rules?.keys).toEqual(expect.arrayContaining(Object.values(state.sets)[0]!));
  });

  it("stays bounded, and keeps an unreadable rule's judgment, while another rule changes 1,000 times", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const unread = `rule_${"3".repeat(24)}`;
    const text = "Write the summary in the pull request.";
    await writeRule(storage, second, "Name the branch after the work.");
    await writeRule(storage, unread, text);
    await record(storage, {});
    judge(() => []);
    await check(storage);
    // A rule file with no title line does not read as a rule.
    await writeFile(resolve(root, `docs/instructions/generated/${unread}.md`), "no title here\n");
    const kept = async () => Object.values((await readAgentMemoryCanonState(root)).sets);
    for (let change = 0; change < 1000; change += 1) {
      await writeRule(storage, second, `Name the branch after work ${change}.`);
      await check(storage);
      // Two rules in force that read, and the last text of the one that does not.
      expect((await kept()).map((keys) => keys.length)).toEqual([3]);
    }
    expect([...(await unsettled(storage)).values()]).toEqual(["rules_unreadable"]);
    await writeRule(storage, unread, text);
    governed.mockClear();
    await check(storage);
    expect(governed).not.toHaveBeenCalled();
    expect([...(await unsettled(storage)).values()]).toEqual([]);
  }, 60_000);

  it("asks the newest entry first", async () => {
    const storage = await project();
    await record(storage, { subject: "merge/older", recordedAt: "2026-12-01T07:00:00.000Z" });
    await record(storage, { subject: "merge/newer", recordedAt: "2026-12-01T08:00:00.000Z" });
    judge(() => []);
    await check(storage);
    expect(await Promise.all([0, 1].map(subject))).toEqual(["merge/newer", "merge/older"]);
  });

  it("marks nothing unchecked when no owner rule is in force", async () => {
    const storage = await project();
    await rm(resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${ruleId}.md`));
    await record(storage, {});
    await check(storage);
    expect(governed).not.toHaveBeenCalled();
    expect((await unsettled(storage)).size).toBe(0);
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
    // One written before the last read keys were kept still reads.
    expect(await recorded(current)).toEqual(state);
    const rules = { ...current.rules, lastRead: { rule_a: "r" } };
    expect(await recorded({ ...current, rules })).toEqual({ ...state, rules });
    for (const wrong of [
      { schemaVersion: 4 },
      { judged: { a: { with: "missing" } } },
      { judged: { a: null } },
      { judged: { a: { with: "s", against: [1] } } },
      { judged: { a: { with: "s", against: ["r"], confirmed: "yes" } } },
      { sets: { s: "r" } },
      { failed: { a: { attempts: 1.5, retryAt: "2026-12-01T12:00:00.000Z" } } },
      { rules: { digest: "d", keys: ["r"], gap: "other" } },
      { rules: { digest: "d", keys: ["r"], gap: null, lastRead: { rule_a: 1 } } },
      { mostEntries: 0 },
    ])
      expect(await recorded({ ...current, ...wrong })).toMatchObject({ unreadable: true });
  });
});

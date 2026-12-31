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
  parseAgentMemoryCanonOneRuleResponse,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import {
  agentMemoryCanonUnchecked,
  readAgentMemoryCanonState,
} from "../src/agent-memory-canon-state.js";
import { AGENT_MEMORY_STATE_ROOT } from "../src/agent-memory-git.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";

// ADR-0996: a changed rule is asked about several settled entries in one call.

vi.mock("../src/instruction-capture-assessment.js", async (original) => ({
  ...(await original<typeof import("../src/instruction-capture-assessment.js")>()),
  runGovernedCaptureCall: vi.fn(),
}));
const governed = vi.mocked(runGovernedCaptureCall);

interface Sent {
  untrustedEntry?: { subject: string };
  untrustedEntries?: { entry: number; subject: string }[];
  /** Only the form for several entries carries its rule here; the other shares its rules. */
  rules?: { ruleId: string }[];
}
interface Asked {
  captureId: string;
  subjects: string[];
  /** The numbers its entries go by. */
  numbers: number[];
  /** Whether the call used the form for several entries. */
  oneRule: boolean;
  rules: string[];
}

const start = "2026-12-01T12:00:00.000Z";
/** A rule of which no two fit in one call. */
const LONG = "Keep every line short. ".repeat(600);
const DAY = 24 * 60 * 60 * 1000;
const asked: Asked[] = [];
/** What the next calls return; a call without one agrees with every rule. */
const answers: ((call: Asked) => unknown)[] = [];
const roots: string[] = [];
const opened: { close(): unknown }[] = [];
let clock = Date.parse(start);
let stop = new AbortController();

/** The rules stand after one line of words. */
const sharedRules = (sharedContext: string) =>
  JSON.parse(sharedContext.slice(sharedContext.indexOf("\n") + 1)) as { ruleId: string }[];

const agreed = (call: Asked) =>
  call.subjects.map((_, index) => ({
    entry: index + 1,
    verdict: "consistent",
    ruleIds: [] as string[],
  }));
const listed = (verdicts: unknown) => ({ schemaVersion: 2, verdicts });

beforeEach(() => {
  asked.length = 0;
  answers.length = 0;
  clock = Date.parse(start);
  stop = new AbortController();
  governed.mockReset();
  governed.mockImplementation(async (input) => {
    const request = (await input.request()) as unknown as Sent;
    const { untrustedEntries: several, untrustedEntry: single } = request;
    const call: Asked = {
      captureId: input.call.captureId,
      subjects: several?.map((entry) => entry.subject) ?? [single!.subject],
      numbers: several?.map((entry) => entry.entry) ?? [],
      oneRule: several !== undefined,
      rules: (request.rules ?? sharedRules(input.sharedContext!)).map((rule) => rule.ruleId),
    };
    asked.push(call);
    const given = answers.shift()?.(call);
    if (given === "deferred") return { status: "deferred", reason: "knowledge_provider_paused" };
    if (given === "failed") return { status: "failed" } as never;
    // As the governed call answers when the resident's stop ends the provider.
    if (given === "cut")
      return { status: "deferred", reason: "knowledge_cancelled", attempted: true };
    const consistent = { schemaVersion: 1, verdict: "consistent", ruleIds: [] };
    const value = given ?? (call.oneRule ? listed(agreed(call)) : consistent);
    return { status: "assessed", provider: "claude", value, usage: null };
  });
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const first = `rule_${"1".repeat(24)}`;
const second = `rule_${"2".repeat(24)}`;
const third = `rule_${"3".repeat(24)}`;

const writeRule = (storage: Pick<ProjectStorage, "paths">, id: string, text: string) =>
  writeFile(
    resolve(storage.paths.repositoryRoot, `docs/instructions/generated/${id}.md`),
    `# Rule ${id}\n\n${text}\n`,
  );

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-one-rule-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_onerule1" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  const paths = resolveProjectPaths(root);
  for (const id of [first, second, third]) await writeRule({ paths }, id, "Keep lines short.");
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

async function record(storage: ProjectStorage, subjects: readonly string[]) {
  for (const subject of subjects) {
    const entry: AgentMemoryEntry = {
      schemaVersion: 1,
      agentId,
      workspaceId: null,
      subject,
      kind: "decision",
      text: `A lesson on ${subject}.`,
      scope: { paths: [], actions: ["merge"] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: "2026-12-01T10:00:00.000Z",
    };
    await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
  }
}

const check = (storage: ProjectStorage) =>
  checkAgentMemoryAgainstCanon(
    {
      storage,
      provider: "claude" as const,
      signal: stop.signal,
      liveWorkPending: async () => false,
      now: () => new Date(clock),
    },
    storage,
    async () => undefined,
  );

/** A project whose `count` entries agreed with every rule; the calls that took are forgotten. */
async function settled(count: number): Promise<ProjectStorage> {
  const storage = await project();
  await record(
    storage,
    Array.from({ length: count }, (_, index) => `merge/${index}`),
  );
  expect(await check(storage)).toMatchObject({ calls: count, checked: count, oneRuleCalls: 0 });
  asked.length = 0;
  return storage;
}

const heldEntries = async (storage: ProjectStorage) =>
  (await readAgentMemory(storage, agentId)).entries
    .filter((stored) => stored.entry.heldAgainstCanon != null)
    .map((stored) => [stored.entry.subject, stored.entry.heldAgainstCanon!.ruleIds]);

describe("a changed owner rule asked about several entries at once (ADR-0996)", () => {
  it("asks about as many settled entries as a call carries, and each of them once", async () => {
    const count = AGENT_MEMORY_CANON_ENTRIES + 3;
    const storage = await settled(count);
    await writeRule(storage, second, "Keep paragraphs short.");
    expect(await check(storage)).toMatchObject({
      calls: 2,
      oneRuleCalls: 2,
      oneRuleEntries: count,
      checked: count,
      due: 0,
      ended: "none_due",
    });
    expect(asked.map((call) => call.subjects.length)).toEqual([AGENT_MEMORY_CANON_ENTRIES, 3]);
    expect(asked.map((call) => call.rules)).toEqual([[second], [second]]);
    expect(asked[1]!.numbers).toEqual([1, 2, 3]);
    expect(asked[1]!.captureId).not.toBe(asked[0]!.captureId);
    expect(new Set(asked.flatMap((call) => call.subjects)).size).toBe(count);
    expect(await check(storage)).toMatchObject({ calls: 0, checked: 0 });
  });

  it("asks about a new entry alone, against every rule, beside the changed rule", async () => {
    const storage = await settled(3);
    await writeRule(storage, second, "Keep paragraphs short.");
    await record(storage, ["merge/new"]);
    expect(await check(storage)).toMatchObject({ calls: 2, oneRuleCalls: 1, oneRuleEntries: 3 });
    const alone = asked.find((call) => !call.oneRule);
    expect(alone).toMatchObject({ subjects: ["merge/new"], rules: [first, second, third] });
    expect(asked.find((call) => call.oneRule)?.subjects).not.toContain("merge/new");
  });

  it.each([
    { entries: 1, changed: [second], text: "Short.", oneRuleCalls: 0, calls: 1 },
    // Both rules fit one call for one entry, so two entries gain nothing by the rule.
    { entries: 2, changed: [second, third], text: "Short.", oneRuleCalls: 0, calls: 2 },
    { entries: 3, changed: [second, third], text: "Short.", oneRuleCalls: 2, calls: 2 },
    // Two long rules take two calls for each entry, so two entries already gain.
    { entries: 2, changed: [second, third], text: LONG, oneRuleCalls: 2, calls: 2 },
  ])(
    "asks $entries entries about $changed.length rules of $text.length characters the way that takes fewer calls",
    async ({ entries, changed, text, oneRuleCalls, calls }) => {
      const storage = await settled(entries);
      for (const id of changed) await writeRule(storage, id, text);
      expect(await check(storage)).toMatchObject({ calls, oneRuleCalls, checked: entries, due: 0 });
      if (oneRuleCalls > 0) expect(asked.map((call) => call.rules)).toEqual([[second], [third]]);
    },
  );

  it("leaves an entry the answer passes over unsettled, and asks it alone later", async () => {
    const storage = await settled(3);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push((call) => listed(agreed(call).filter(({ entry }) => entry !== 2)));
    expect(await check(storage)).toMatchObject({ calls: 1, checked: 2, failed: 1, due: 0 });
    const missed = asked[0]!.subjects[1];
    asked.length = 0;
    await writeRule(storage, third, "Keep files short.");
    clock += DAY;
    await check(storage);
    expect(asked).toHaveLength(2);
    expect(asked.find((call) => !call.oneRule)).toMatchObject({
      subjects: [missed],
      rules: [second, third],
    });
    expect(asked.find((call) => call.oneRule)?.subjects).not.toContain(missed);
  });

  const ENTRIES = AGENT_MEMORY_CANON_ENTRIES;
  /** Every call that carries one of these entries gives no answer; `carried` keeps the calls' sizes. */
  const failing = (subjects: readonly string[]) => {
    answers.length = 0;
    for (let call = 0; call < 10 * ENTRIES; call += 1)
      answers.push(({ subjects: sent }) =>
        sent.some((subject) => subjects.includes(subject)) ? "failed" : undefined,
      );
  };
  const statePath = (storage: ProjectStorage, name: string) =>
    resolve(storage.paths.repositoryRoot, AGENT_MEMORY_STATE_ROOT, name);
  const carried = () => asked.map((call) => call.subjects.length);
  /** The settled entries in the order a call carries them. */
  const inOrder = async (storage: ProjectStorage) => {
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(() => "deferred");
    await check(storage);
    return asked.splice(0)[0]!.subjects;
  };

  it.each([
    ["failed", () => "failed"],
    ["unreadable", () => listed("none")],
    ["empty", () => listed([])],
  ])("puts off no entry of a shared %s call, and asks half as many next", async (_, answer) => {
    const storage = await settled(8);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(answer);
    const result = await check(storage);
    expect(result).toMatchObject({ calls: 3, unanswered: 1, checked: 8, failed: 0, due: 0 });
    expect(carried()).toEqual([8, 4, 4]);
  });

  it.each([
    ["first", 0, [20, 10, 5, 2, 1, 1, 2, 4, 8, 4]],
    ["middle", 10, [20, 10, 10, 5, 2, 1, 1, 2, 4, 2]],
    ["last", 19, [20, 10, 10, 5, 5, 2, 3, 1, 2, 1, 1]],
  ])("puts off only the entry that fails, when it is the %s", async (_, at, sizes) => {
    const storage = await settled(ENTRIES);
    const poison = (await inOrder(storage))[at]!;
    failing([poison]);
    expect(await check(storage)).toMatchObject({ checked: ENTRIES - 1, failed: 1, due: 0 });
    expect(carried()).toEqual(sizes);
    asked.length = 0;
    clock += DAY;
    expect(await check(storage)).toMatchObject({ calls: 1, failed: 1, unanswered: 1 });
    expect(asked[0]).toMatchObject({ subjects: [poison], oneRule: false });
  });

  it("puts off each of two entries that fail, and no other", async () => {
    const storage = await settled(ENTRIES);
    const order = await inOrder(storage);
    failing([order[3]!, order[15]!]);
    expect(await check(storage)).toMatchObject({ checked: ENTRIES - 2, failed: 2, due: 0 });
  });

  it("puts off the only entry of a call about one rule, and goes on to the others", async () => {
    const storage = await settled(ENTRIES + 1);
    await writeRule(storage, second, LONG);
    await writeRule(storage, third, LONG);
    // One entry more than a call carries is left over, and then its text reaches an agent.
    answers.push(
      () => undefined,
      () => "deferred",
    );
    await check(storage);
    const [shared] = asked.splice(0) as [Asked];
    const { entries } = await readAgentMemory(storage, agentId);
    const left = entries.find(({ entry }) => !shared.subjects.includes(entry.subject))!;
    const path = statePath(storage, "reached.json");
    const kept = JSON.parse(await readFile(path, "utf8")) as { at: Record<string, string> };
    clock += 60_000;
    const at = { ...kept.at, [left.itemId]: new Date(clock).toISOString() };
    await writeFile(path, JSON.stringify({ ...kept, at }));
    // Every call that carries it fails, up to more calls than a pass that goes on would take.
    failing([left.entry.subject]);
    answers.length = 5;
    answers.push(() => "deferred");
    expect(await check(storage)).toMatchObject({ checked: ENTRIES, failed: 1, due: 0 });
    // One entry and one rule go in the words for one entry, whose contradiction needs no second call.
    expect(asked[0]).toMatchObject({
      subjects: [left.entry.subject],
      rules: [second],
      oneRule: false,
    });
    expect(carried()).toEqual([1, ENTRIES]);
  });

  it("goes on from the number it had reached when a pass ends or a deferral cuts it", async () => {
    const storage = await settled(ENTRIES);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(
      () => "failed",
      () => "failed",
      () => "deferred",
    );
    expect(await check(storage)).toMatchObject({ unanswered: 2, failed: 0, ended: "deferred" });
    asked.length = 0;
    expect(await check(storage)).toMatchObject({ checked: ENTRIES, due: 0 });
    expect(carried()).toEqual([5, 10, 5]);
    // The calls are answered again, so the next changed rule starts from the most.
    asked.length = 0;
    await writeRule(storage, third, "Keep files short.");
    await check(storage);
    expect(carried()).toEqual([ENTRIES]);
  });

  it.each([
    [2, 3, [2, 1]],
    // A build that carried more wrote it: the most this one carries stands, and no judgment is lost.
    [1000, ENTRIES + 1, [ENTRIES, 1]],
  ])("reads a record that allows %i entries", async (mostEntries, count, sizes) => {
    const storage = await settled(count);
    const path = statePath(storage, "canon-checks.json");
    const kept = JSON.parse(await readFile(path, "utf8")) as object;
    expect(kept).not.toHaveProperty("mostEntries");
    await writeFile(path, JSON.stringify({ ...kept, mostEntries }));
    await writeRule(storage, second, "Keep paragraphs short.");
    expect(await check(storage)).toMatchObject({ checked: count, due: 0 });
    expect(carried()).toEqual(sizes);
    expect(asked[0]!.rules).toEqual([second]);
  });

  it("does not let an answer about a new entry end the search", async () => {
    const storage = await settled(ENTRIES);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(
      () => "failed",
      () => "failed",
      () => "deferred",
    );
    await check(storage);
    await record(storage, ["merge/new"]);
    asked.length = 0;
    await check(storage);
    expect(carried().filter((size) => size > 1)[0]).toBe(5);
  });

  it("asks a deferred question again as itself, and another under another name", async () => {
    const storage = await settled(3);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(() => "deferred");
    expect(await check(storage)).toMatchObject({
      calls: 0,
      oneRuleCalls: 0,
      oneRuleEntries: 0,
      due: 3,
      ended: "deferred",
    });
    await check(storage);
    expect(asked[1]).toEqual(asked[0]);
    await writeRule(storage, second, "Keep every paragraph short.");
    await check(storage);
    expect(asked[2]!.subjects).toEqual(asked[0]!.subjects);
    expect(asked[2]!.captureId).not.toBe(asked[0]!.captureId);
  });

  it("notes nothing about the entries of a call the resident's stop cut short", async () => {
    const storage = await settled(3);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(() => {
      stop.abort();
      return "cut";
    });
    expect(await check(storage)).toMatchObject({
      failed: 0,
      checked: 0,
      due: 3,
      ended: "deferred",
      deferral: "knowledge_cancelled",
    });
    stop = new AbortController();
    expect(await check(storage)).toMatchObject({ calls: 1, checked: 3 });
  });
});

describe("a contradiction from a call about several entries (ADR-1062)", () => {
  const contradicts = (ruleId: string) => () => ({
    schemaVersion: 1,
    verdict: "contradicts",
    ruleIds: [ruleId],
  });
  /** An answer about several entries that names the one at `at` as contradicted. */
  const names = (at: number, ruleId: string) => (call: Asked) =>
    listed(
      agreed(call).map((verdict) =>
        verdict.entry === at + 1
          ? { ...verdict, verdict: "contradicts", ruleIds: [ruleId] }
          : verdict,
      ),
    );
  const statePath = (storage: ProjectStorage) =>
    resolve(storage.paths.repositoryRoot, AGENT_MEMORY_STATE_ROOT, "canon-checks.json");
  const unchecked = async (storage: ProjectStorage) => {
    const { entries } = await readAgentMemory(storage, agentId);
    const { rules } = await readAgentMemoryCanonState(storage.paths.repositoryRoot);
    const { repositoryRoot } = storage.paths;
    const marks = await agentMemoryCanonUnchecked(repositoryRoot, entries, rules!.digest);
    return entries.flatMap(({ itemId, entry }) =>
      marks.has(itemId) ? [[entry.subject, marks.get(itemId)]] : [],
    );
  };
  /** Three settled entries, one of which a shared call names; then what `next` answers. */
  async function suspected(...next: ((call: Asked) => unknown)[]) {
    const storage = await settled(3);
    await writeRule(storage, second, "Keep paragraphs short.");
    answers.push(names(1, second), ...next);
    const result = await check(storage);
    return { storage, result, subject: asked[0]!.subjects[1]! };
  }

  /** Holds one entry, then takes from the record what a build before this one did not keep. */
  async function heldByEarlierBuild(rules: readonly string[] = [second]) {
    const storage = await settled(1);
    for (const id of rules) await writeRule(storage, id, "Keep paragraphs short.");
    answers.push(() => ({ schemaVersion: 1, verdict: "contradicts", ruleIds: rules }));
    await check(storage);
    const [subject] = asked[0]!.subjects as [string];
    const kept = JSON.parse(await readFile(statePath(storage), "utf8")) as {
      judged: Record<string, { confirmed?: true }>;
    };
    for (const judged of Object.values(kept.judged)) delete judged.confirmed;
    await writeFile(statePath(storage), JSON.stringify(kept));
    asked.length = 0;
    return { storage, subject };
  }

  it("holds the entry once a question about it alone says the same", async () => {
    const { storage, result, subject } = await suspected(contradicts(second));
    expect(result).toMatchObject({ calls: 2, oneRuleCalls: 1, checked: 3, held: 1, due: 0 });
    expect(result).toMatchObject({ suspected: 1, confirmed: 1, cleared: 0 });
    expect(asked[1]).toMatchObject({ subjects: [subject], rules: [second], oneRule: false });
    expect(await heldEntries(storage)).toEqual([[subject, [second]]]);
    expect(await check(storage)).toMatchObject({ calls: 0, checked: 0 });
  });

  it("holds nothing when that question disagrees, and asks no more", async () => {
    const { storage, result } = await suspected();
    expect(result).toMatchObject({ calls: 2, checked: 3, held: 0, released: 0, due: 0 });
    expect(result).toMatchObject({ suspected: 1, confirmed: 0, cleared: 1 });
    expect(await heldEntries(storage)).toEqual([]);
    expect(await unchecked(storage)).toEqual([]);
    // The answer leaves no suspicion in the record.
    const { judged } = await readAgentMemoryCanonState(storage.paths.repositoryRoot);
    expect(Object.values(judged).filter(({ against }) => against !== undefined)).toEqual([]);
    expect(await check(storage)).toMatchObject({ calls: 0, checked: 0 });
  });

  it("keeps the suspicion across passes, and shows the entry unchecked and not held", async () => {
    const { storage, result, subject } = await suspected(() => "deferred");
    expect(result).toMatchObject({ checked: 2, held: 0, suspected: 1, due: 1, ended: "deferred" });
    expect(await heldEntries(storage)).toEqual([]);
    expect(await unchecked(storage)).toEqual([[subject, "not_checked_yet"]]);
    asked.length = 0;
    // A newer entry would go first; the suspicion goes before it.
    await record(storage, ["merge/new"]);
    answers.push(contradicts(second));
    expect(await check(storage)).toMatchObject({ calls: 2, suspected: 0, confirmed: 1, held: 1 });
    expect(asked.map((call) => call.subjects)).toEqual([[subject], ["merge/new"]]);
    expect(await heldEntries(storage)).toEqual([[subject, [second]]]);
  });

  it("puts off only the entry whose question gets no answer, and asks that question again", async () => {
    const { storage, result, subject } = await suspected(() => "failed");
    expect(result).toMatchObject({ calls: 2, checked: 2, failed: 1, unanswered: 1, due: 0 });
    expect(result).toMatchObject({ confirmed: 0, cleared: 0, ended: "none_due" });
    expect(await unchecked(storage)).toEqual([[subject, "check_failed"]]);
    expect(await check(storage)).toMatchObject({ calls: 0 });
    asked.length = 0;
    clock += DAY;
    expect(await check(storage)).toMatchObject({ calls: 1, cleared: 1, checked: 1 });
    expect(asked[0]).toMatchObject({ subjects: [subject], rules: [second] });
  });

  it("goes on to the rules left once a suspicion is cleared", async () => {
    const storage = await settled(3);
    for (const id of [second, third]) await writeRule(storage, id, LONG);
    answers.push(names(0, second));
    expect(await check(storage)).toMatchObject({ checked: 3, cleared: 1, held: 0, due: 0 });
    const [shared] = asked as [Asked];
    expect(asked.map((call) => [call.rules, call.subjects.length])).toEqual([
      [[second], 3],
      [[second], 1],
      [[third], 3],
    ]);
    expect(asked[1]!.subjects).toEqual([shared.subjects[0]]);
  });

  it("asks about each of two suspected rules by itself", async () => {
    const { storage, subject } = await heldByEarlierBuild([second, third]);
    answers.push(() => undefined, contradicts(third));
    expect(await check(storage)).toMatchObject({ calls: 2, cleared: 1, confirmed: 1, held: 1 });
    expect(asked.map((call) => call.rules)).toEqual([[second], [third]]);
    expect(await heldEntries(storage)).toEqual([[subject, [third]]]);
  });

  it("drops a suspicion of words the rule no longer has", async () => {
    const { storage } = await suspected(() => "deferred");
    asked.length = 0;
    await writeRule(storage, second, "Keep every paragraph short.");
    expect(await check(storage)).toMatchObject({ calls: 1, oneRuleCalls: 1, confirmed: 0 });
    expect(await readFile(statePath(storage), "utf8")).not.toContain("against");
  });

  it("asks once about a hold an earlier build wrote, and releases it when the answer disagrees", async () => {
    const { storage, subject } = await heldByEarlierBuild();
    expect(await check(storage)).toMatchObject({ calls: 1, cleared: 1, released: 1, checked: 1 });
    expect(asked[0]).toMatchObject({ subjects: [subject], rules: [second], oneRule: false });
    expect(await heldEntries(storage)).toEqual([]);
    expect(await check(storage)).toMatchObject({ calls: 0, checked: 0 });
  });

  it("keeps such a hold, without a new version, when the answer agrees or does not come", async () => {
    const { storage, subject } = await heldByEarlierBuild();
    const version = async () =>
      (await readAgentMemory(storage, agentId)).entries.find(
        ({ entry }) => entry.subject === subject,
      );
    const before = await version();
    answers.push(() => "failed");
    expect(await check(storage)).toMatchObject({ calls: 1, failed: 1, released: 0 });
    expect(await version()).toEqual(before);
    clock += DAY;
    answers.push(contradicts(second));
    expect(await check(storage)).toMatchObject({ calls: 1, confirmed: 1, checked: 1, held: 0 });
    expect(await version()).toEqual(before);
    expect(await check(storage)).toMatchObject({ calls: 0, checked: 0 });
  });
});

describe("an answer about several entries", () => {
  const verdict = (entry: unknown, value = "consistent", ruleIds: unknown = []) => ({
    entry,
    verdict: value,
    ruleIds,
  });

  it("gives one verdict for each entry, and none where the answer states none", () => {
    expect(
      parseAgentMemoryCanonOneRuleResponse(
        listed([
          verdict(6, "contradicts", [second]),
          verdict(1, "contradicts", [first]),
          verdict(2),
          verdict(2, "contradicts", [first]),
          verdict(4, "contradicts"),
          verdict(5),
        ]),
        6,
        first,
      ),
    ).toEqual([
      { verdict: "contradicts", ruleIds: [first] },
      null,
      null,
      null,
      { verdict: "consistent" },
      null,
    ]);
  });

  it.each([
    ["no object", null],
    ["another version", { schemaVersion: 1, verdicts: [verdict(1)] }],
    ["no list", listed("none")],
    ["an entry that was not sent", listed([verdict(1), verdict(3)])],
    ["an entry without a number", listed([verdict("1")])],
    ["an item that is no object", listed([null])],
  ])("reads nothing from %s", (_, value) => {
    expect(() => parseAgentMemoryCanonOneRuleResponse(value, 2, first)).toThrow(TypeError);
  });
});

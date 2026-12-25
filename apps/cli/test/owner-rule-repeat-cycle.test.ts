import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  knowledgeStoreDirectory,
  openKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  ownerRuleRepeats,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  runOwnerRuleRepeatCycle,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readOwnerRuleTurnAttention } from "../src/turn-judgment-attention.js";
import { migrateRulesToStore, storeCommandRepository } from "./knowledge-store-command-fixture.js";

// A write that lands between the cycle's read of a rule's profile and its own change of that rule.
const race = vi.hoisted(() => ({
  before: null as null | { ruleId: string; write: (storage: unknown) => Promise<unknown> },
}));
vi.mock(
  "../../../packages/repository-knowledge-runtime/src/knowledge-rule-changes.js",
  async (original) => {
    const actual =
      await original<
        typeof import("../../../packages/repository-knowledge-runtime/src/knowledge-rule-changes.js")
      >();
    return {
      ...actual,
      changeKnowledgeRule: async (...args: Parameters<typeof actual.changeKnowledgeRule>) => {
        const before = race.before;
        if (before !== null && before.ruleId === args[1].ruleId) {
          race.before = null;
          await before.write(args[0]);
        }
        return actual.changeKnowledgeRule(...args);
      },
    };
  },
);

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-owner-rule-repeat-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const RULE = `rule_${"a".repeat(24)}`;
const OTHER = `rule_${"b".repeat(24)}`;
const LATER = `rule_${"c".repeat(24)}`;
const JUNO = `agt_${"j".repeat(24)}`;
const MIRA = `agt_${"m".repeat(24)}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-06T15:00:00.000Z");

function turn(agentId: string, at: string, ruleIds: string[]): TurnJudgmentEntry {
  return {
    turnKey: `turn:${agentId}:${at}`,
    at,
    updatedAt: at,
    agentId,
    sessionDigest: `sha256:${agentId}`,
    turnDigest: `sha256:${at}`,
    provider: "claude",
    judge: null,
    status: "judged",
    rules: ruleIds.map((ruleId) => ({
      ruleId,
      contentHash: `sha256:${"0".repeat(64)}`,
      result: "violated" as const,
    })),
    violations: ruleIds.map((ruleId) => ({
      ruleId,
      kind: "message" as const,
      index: 0,
      quote: `An English line at ${at}.`,
      judgmentDigest: `sha256:${"1".repeat(64)}`,
      // Every confirmed check answers the same verdict, so its digest is the same.
      checkDigest: `sha256:${"2".repeat(64)}`,
    })),
    transcript: null,
  };
}

async function repository(migrated = true): Promise<string> {
  const root = await storeCommandRepository(roots, "# Rule a\n\nKeep rule a.\n");
  if (migrated)
    await migrateRulesToStore(
      root,
      new Map([
        [RULE, "# Rule a\n\nKeep rule a.\n"],
        [OTHER, "# Rule b\n\nKeep rule b.\n"],
        [LATER, "# Rule c\n\nKeep rule c.\n"],
      ]),
      stateDirectory,
    );
  return root;
}

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

const profile = (root: string, ruleId: string) =>
  withStore(root, (storage) =>
    readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId),
  );
const events = (root: string, type: string) =>
  withStore(root, async (storage): Promise<Array<{ eventId: string } & Record<string, unknown>>> =>
    storage.events
      .list({ afterSeq: 0, limit: 500 })
      .filter((event) => event.type === type)
      .map((event) => ({ eventId: event.eventId, ...(event.payload as Record<string, unknown>) })),
  );
const judgments = (root: string, entries: TurnJudgmentEntry[]) =>
  writeTurnJudgments(root, entries, { now: NOW, waitMs: 1000 });
// What the owner's report says the third step does with the rule.
const reported = async (root: string, ruleId: string) =>
  (await readOwnerRuleTurnAttention(root, NOW)).flatMap((item) =>
    item.kind === "owner_rule_repeated" && item.ruleId === ruleId ? [item.instruction] : [],
  );
const owner = (root: string, ruleId: string, toWeight: "required" | "reference") =>
  withStore(root, (storage) =>
    changeKnowledgeRule(storage, {
      ruleId,
      now: NOW,
      request: { kind: "weight", toWeight, reason: "stated", by: "owner", evidenceRefs: [] },
    }),
  );

describe("the third step of a repeated owner rule (ADR-0744)", () => {
  it("records each third-step turn once and raises a normal rule to required", async () => {
    const root = await repository();
    const third = [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE, TURN_PROMISE_REQUIREMENT_ID]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE, TURN_PROMISE_REQUIREMENT_ID]),
      turn(JUNO, "2026-12-06T14:20:00.000Z", [TURN_PROMISE_REQUIREMENT_ID]),
    ];
    // A second step records nothing: Mira broke the other rule in two turns.
    const second = [
      turn(MIRA, "2026-12-06T14:04:40.454Z", [OTHER]),
      turn(MIRA, "2026-12-06T14:16:22.505Z", [OTHER]),
    ];
    await judgments(root, [...third, ...second]);

    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toEqual({
      status: "settled",
      observed: 3,
      raised: [RULE],
      returned: [],
      notRaised: [{ ruleId: TURN_PROMISE_REQUIREMENT_ID, reason: "not_an_owner_rule" }],
      notReturned: [],
    });
    const observed = await events(root, "knowledge.rule.violation_observed");
    const [repeat] = ownerRuleRepeats(third, NOW).filter((item) => item.ruleId === RULE);
    expect(
      observed.map(({ ruleId, source, evidenceRef, occurredAt }) => ({
        ruleId,
        source,
        evidenceRef,
        occurredAt,
      })),
    ).toEqual(
      repeat!.turns.map((item) => ({
        ruleId: RULE,
        source: "check_failed",
        evidenceRef: item.evidenceDigest,
        occurredAt: item.at,
      })),
    );
    expect(await profile(root, RULE)).toMatchObject({ weight: "required", raisedByLervo: true });
    expect(await profile(root, OTHER)).toMatchObject({ weight: "normal" });
    const [said] = await reported(root, RULE);
    expect(said).toContain("raises a normal rule to required");
    const [raise] = await events(root, "knowledge.rule.weight_changed");
    expect(raise).toMatchObject({
      ruleId: RULE,
      fromWeight: "normal",
      toWeight: "required",
      by: "lervo",
      reason: "violations",
      evidenceRefs: observed.map((event) => event.eventId),
    });

    // The next cycle finds the same events and changes nothing.
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({
      status: "settled",
      observed: 3,
      raised: [],
    });
    expect(await events(root, "knowledge.rule.violation_observed")).toHaveLength(3);
    expect(await events(root, "knowledge.rule.weight_changed")).toHaveLength(1);
  });

  it("records the turns of a rule the owner weighted otherwise, and says why it is not raised", async () => {
    const root = await repository();
    await owner(root, OTHER, "reference");
    await judgments(root, [
      turn(MIRA, "2026-12-06T14:04:40.454Z", [OTHER]),
      turn(MIRA, "2026-12-06T14:16:22.505Z", [OTHER]),
      turn(MIRA, "2026-12-06T14:21:08.158Z", [OTHER]),
    ]);
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({
      status: "settled",
      observed: 3,
      raised: [],
      notRaised: [{ ruleId: OTHER, reason: "weight_reference" }],
    });
    expect(await profile(root, OTHER)).toMatchObject({ weight: "reference" });
    expect(await events(root, "knowledge.rule.violation_observed")).toHaveLength(3);
  });

  it("records and raises nothing for a rule the owner ended, and says so once", async () => {
    const root = await repository();
    const hours = [
      "2026-12-06T13:50:53.902Z",
      "2026-12-06T13:52:04.569Z",
      "2026-12-06T14:16:15.385Z",
    ];
    await judgments(
      root,
      [JUNO, MIRA].flatMap((agent) => hours.map((at) => turn(agent, at, [RULE, OTHER]))),
    );
    await withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId: RULE,
        now: NOW,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    );
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({
      status: "settled",
      raised: [OTHER],
      notRaised: [{ ruleId: RULE, reason: "rule_ended" }],
    });
    const observed = await events(root, "knowledge.rule.violation_observed");
    expect(new Set(observed.map((event) => event.ruleId))).toEqual(new Set([OTHER]));
    expect(await profile(root, RULE)).toMatchObject({ weight: "normal", raisedByLervo: false });
  });

  it("returns a rule Lervo raised to normal after 30 quiet days, never one the owner raised", async () => {
    const root = await repository();
    await owner(root, OTHER, "required");
    await judgments(root, [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE]),
    ]);
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({ raised: [RULE] });

    // Thirty days after the newest violation is not yet past them.
    const newest = Date.parse("2026-12-06T14:16:15.385Z");
    expect(
      await runOwnerRuleRepeatCycle({ root, now: new Date(newest + 30 * DAY_MS) }),
    ).toMatchObject({ observed: 0, returned: [] });
    expect(await profile(root, RULE)).toMatchObject({ weight: "required" });

    const later = new Date(newest + 30 * DAY_MS + 1);
    expect(await runOwnerRuleRepeatCycle({ root, now: later })).toEqual({
      status: "settled",
      observed: 0,
      raised: [],
      returned: [RULE],
      notRaised: [],
      notReturned: [],
    });
    expect(await profile(root, RULE)).toMatchObject({ weight: "normal", raisedByLervo: false });
    expect(await profile(root, OTHER)).toMatchObject({ weight: "required" });
    const [raise, back] = (await events(root, "knowledge.rule.weight_changed")).filter(
      (event) => event.ruleId === RULE,
    );
    expect(back).toMatchObject({
      fromWeight: "required",
      toWeight: "normal",
      by: "lervo",
      reason: "violations_stopped",
      evidenceRefs: [raise!.eventId],
    });
    // Returned once: the next cycle finds the rule normal.
    expect(await runOwnerRuleRepeatCycle({ root, now: later })).toMatchObject({ returned: [] });
  });

  it("leaves a rule the owner restated after Lervo raised it, without a refusal", async () => {
    const root = await repository();
    await judgments(root, [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE]),
    ]);
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({ raised: [RULE] });
    await withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId: RULE,
        now: NOW,
        request: {
          kind: "weight",
          toWeight: "normal",
          reason: "stated",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    );
    await owner(root, RULE, "required");
    const later = new Date(Date.parse("2026-12-06T14:16:15.385Z") + 31 * DAY_MS);
    expect(await runOwnerRuleRepeatCycle({ root, now: later })).toMatchObject({
      returned: [],
      notReturned: [],
    });
    expect(await profile(root, RULE)).toMatchObject({ weight: "required", raisedByLervo: false });
  });

  it("names a refused raise and still raises the next rule and returns a quiet one", async () => {
    const root = await repository();
    await judgments(root, [
      turn(MIRA, "2026-12-06T13:50:53.902Z", [OTHER]),
      turn(MIRA, "2026-12-06T13:52:04.569Z", [OTHER]),
      turn(MIRA, "2026-12-06T14:16:15.385Z", [OTHER]),
    ]);
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toMatchObject({ raised: [OTHER] });

    // A month on, OTHER is quiet and Juno breaks two rules in three turns. The owner weights the
    // first one after the cycle read its profile, so Lervo's raise of it is refused.
    const later = new Date(Date.parse("2026-12-06T14:16:15.385Z") + 31 * DAY_MS);
    const hours = (count: number) => new Date(later.getTime() - count * 3_600_000).toISOString();
    await writeTurnJudgments(
      root,
      [3, 2, 1].map((count) => turn(JUNO, hours(count), [RULE, LATER])),
      { now: later, waitMs: 1000 },
    );
    race.before = {
      ruleId: RULE,
      write: (storage) =>
        changeKnowledgeRule(storage as KnowledgeStoreStorage, {
          ruleId: RULE,
          now: later,
          request: {
            kind: "weight",
            toWeight: "reference",
            reason: "stated",
            by: "owner",
            evidenceRefs: [],
          },
        }),
    };
    expect(await runOwnerRuleRepeatCycle({ root, now: later })).toEqual({
      status: "settled",
      observed: 6,
      raised: [LATER],
      returned: [OTHER],
      notRaised: [{ ruleId: RULE, reason: "knowledge_rule_change_refused" }],
      notReturned: [],
    });
    expect(race.before).toBeNull();
    expect(await profile(root, RULE)).toMatchObject({ weight: "reference" });
    expect(await profile(root, LATER)).toMatchObject({ weight: "required", raisedByLervo: true });
    expect(await profile(root, OTHER)).toMatchObject({ weight: "normal", raisedByLervo: false });
  });

  it("counts and writes nothing when the turn-judgment record cannot be read", async () => {
    const root = await repository();
    await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
    await writeFile(resolve(root, ".lervo/state/knowledge/turn-judgments.json"), "{not json");
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toEqual({
      status: "judgments_unreadable",
    });
    expect(await events(root, "knowledge.rule.violation_observed")).toEqual([]);
  });

  it("writes nothing while the repository still holds its owner rules", async () => {
    const root = await repository(false);
    await judgments(root, [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE]),
    ]);
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toEqual({
      status: "repository_authority",
    });
    expect(await events(root, "knowledge.rule.violation_observed")).toEqual([]);
    // The owner's report says so instead of promising a raise the cycle did not make.
    const [said] = await reported(root, RULE);
    expect(said).toContain("still in the repository");
    expect(said).not.toContain("raises a normal rule");
  });

  it("says what the cycle does on a host with no store whose policy names the store", async () => {
    const root = await repository(false);
    // A fresh clone of a moved repository: its policy names the store, and no store is here yet.
    const policy = resolve(root, ".lervo/knowledge/policy.yaml");
    await writeFile(
      policy,
      `${(await readFile(policy, "utf8")).replace(/\nknowledge:\n(?: {2}.*\n)*/u, "\n")}knowledge:\n  authority: store\n`,
    );
    await expect(
      access(
        resolve(knowledgeStoreDirectory("prj_knowledgecmd01", stateDirectory), "events.sqlite"),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await judgments(root, [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE]),
    ]);
    const [said] = await reported(root, RULE);
    expect(said).toContain("still in the repository");
    expect(said).not.toContain("raises a normal rule");
    expect(await runOwnerRuleRepeatCycle({ root, now: NOW })).toEqual({
      status: "repository_authority",
    });
  });

  it("says it cannot tell whether the rule is raised when the store cannot be read", async () => {
    const root = await repository();
    await judgments(root, [
      turn(JUNO, "2026-12-06T13:50:53.902Z", [RULE]),
      turn(JUNO, "2026-12-06T13:52:04.569Z", [RULE]),
      turn(JUNO, "2026-12-06T14:16:15.385Z", [RULE]),
    ]);
    const store = knowledgeStoreDirectory("prj_knowledgecmd01", stateDirectory);
    await rm(store, { recursive: true, force: true });
    await mkdir(store, { recursive: true });
    await writeFile(resolve(store, "events.sqlite"), "not a database");
    const [said] = await reported(root, RULE);
    expect(said).toContain("could not read who holds the project's owner rules");
    expect(said).not.toContain("still in the repository");
  });
});

// The resident's enforcement cycle when a write fails (ADR-0769): the attempt is recorded before
// any call, so a derivation whose profile or state write throws waits a day instead of being a
// placement every cycle, and a cycle that cannot record the attempt makes no call.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  runKnowledgeRuleEnforcementCycle,
  type KnowledgeRuleEnforcementCycleResult,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readKnowledgeRuleEnforcementState } from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-attempts.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const failing = vi.hoisted(() => ({ profiles: false, stateWrites: [] as boolean[] }));
vi.mock(
  "../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-write.js",
  async (original) => {
    const actual =
      await original<
        typeof import("../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-write.js")
      >();
    return {
      ...actual,
      recordKnowledgeRuleEnforcements: vi.fn(
        async (...args: Parameters<typeof actual.recordKnowledgeRuleEnforcements>) => {
          if (failing.profiles) throw new Error("profile store unwritable");
          return actual.recordKnowledgeRuleEnforcements(...args);
        },
      ),
    };
  },
);
vi.mock(
  "../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-attempts.js",
  async (original) => {
    const actual =
      await original<
        typeof import("../../../packages/repository-knowledge-runtime/src/knowledge-rule-enforcement-attempts.js")
      >();
    return {
      ...actual,
      // Each write takes the next planned outcome, `true` failing it; past the plan, writes succeed.
      writeKnowledgeRuleEnforcementEntry: vi.fn(
        async (...args: Parameters<typeof actual.writeKnowledgeRuleEnforcementEntry>) => {
          if (failing.stateWrites.shift() === true) throw new Error("attempt state unwritable");
          return actual.writeKnowledgeRuleEnforcementEntry(...args);
        },
      ),
    };
  },
);

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-enforcement-failures-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
  failing.profiles = false;
  failing.stateWrites = [];
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const craft =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    classification:\n      - repository-scope\n---\n\n# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard.\n";

async function storeRepository(): Promise<string> {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(root, new Map([[STORE_COMMAND_RULE_ID, craft]]), stateDirectory);
  return root;
}

/** Answers both calls, or holds the check back when `heldCheck`; records each stage it ran. */
function answering(calls: string[], heldCheck = false): KnowledgeRuleScopeAsk {
  return async ({ stage }) => {
    calls.push(stage);
    if (stage === "check")
      return heldCheck
        ? { status: "deferred" }
        : {
            status: "answered",
            value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
          };
    return {
      status: "answered",
      value: {
        schemaVersion: 1,
        points: [{ point: "turn_words", check: "Each reply holds one craft standard." }],
        none: null,
        noMechanism: [],
      },
    };
  };
}

async function cycle(
  root: string,
  ask: KnowledgeRuleScopeAsk,
  now: Date,
): Promise<KnowledgeRuleEnforcementCycleResult> {
  const storage = await openProjectStorage(root);
  try {
    return await runKnowledgeRuleEnforcementCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => now,
      },
      {
        openStore: (each) => openKnowledgeStoreStorage(each, { home: stateDirectory }),
        readCiChecks: async () => [],
        ask: () => ask,
      },
    );
  } finally {
    await storage.close();
  }
}

const now = new Date("2026-12-08T02:00:00.000Z");
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

it("waits a day after a derivation whose profile could not be stored, instead of placing it every cycle (ADR-0769)", async () => {
  const root = await storeRepository();
  const calls: string[] = [];
  failing.profiles = true;
  await expect(cycle(root, answering(calls), now)).rejects.toThrow("profile store unwritable");
  expect(calls).toEqual(["derive", "check"]);
  expect((await readKnowledgeRuleEnforcementState(root)).attempts).toEqual({
    [STORE_COMMAND_RULE_ID]: { contentHash: expect.any(String), at: now.toISOString() },
  });
  calls.length = 0;
  expect(await cycle(root, answering(calls), minutes(1))).toEqual({ status: "idle" });
  expect(await cycle(root, answering(calls), minutes(2))).toEqual({ status: "idle" });
  expect(calls).toEqual([]);
  // A day later the text is derived again, through the share, and its profile is stored.
  failing.profiles = false;
  expect(await cycle(root, answering(calls), minutes(24 * 60))).toMatchObject({
    status: "placed",
    ruleId: STORE_COMMAND_RULE_ID,
  });
  expect(calls).toEqual(["derive", "check"]);
});

it("waits a day after a derivation whose not-placed state could not be written (ADR-0769)", async () => {
  const root = await storeRepository();
  const calls: string[] = [];
  const failed: KnowledgeRuleScopeAsk = async ({ stage }) => {
    calls.push(stage);
    return { status: "failed" };
  };
  // The attempt is recorded before the call; only the write after it fails.
  failing.stateWrites = [false, true];
  await expect(cycle(root, failed, now)).rejects.toThrow("attempt state unwritable");
  expect(calls).toEqual(["derive"]);
  calls.length = 0;
  expect(await cycle(root, failed, minutes(1))).toEqual({ status: "idle" });
  expect(await cycle(root, failed, minutes(2))).toEqual({ status: "idle" });
  expect(calls).toEqual([]);
});

it("makes no call when the attempt it would spend cannot be recorded (ADR-0769)", async () => {
  const root = await storeRepository();
  const calls: string[] = [];
  failing.stateWrites = [true];
  expect(await cycle(root, answering(calls), now)).toEqual({
    status: "not_placed",
    ruleId: STORE_COMMAND_RULE_ID,
    reason: "attempt_unrecorded",
  });
  expect(calls).toEqual([]);
  expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
    attempts: {},
    held: {},
    waited: {},
  });
  // Once the state can be written, the text's first derivation runs as a placement.
  expect(await cycle(root, answering(calls), minutes(1))).toMatchObject({ status: "placed" });
  expect(calls).toEqual(["derive", "check"]);
});

it("keeps a held-back proposal and its wait when its check throws, and spends the attempt (ADR-0769)", async () => {
  const root = await storeRepository();
  const calls: string[] = [];
  expect(await cycle(root, answering(calls, true), now)).toEqual({
    status: "waiting",
    ruleId: STORE_COMMAND_RULE_ID,
  });
  const held = await readKnowledgeRuleEnforcementState(root);
  expect(Object.keys(held.held)).toEqual([STORE_COMMAND_RULE_ID]);
  expect(held.attempts).toEqual({});
  const throwing: KnowledgeRuleScopeAsk = async ({ stage }) => {
    calls.push(stage);
    throw new Error("usage record unwritable");
  };
  calls.length = 0;
  await expect(cycle(root, throwing, minutes(1))).rejects.toThrow("usage record unwritable");
  expect(calls).toEqual(["check"]);
  // The proposal and when its check was held back are kept; only the attempt is new.
  expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
    attempts: {
      [STORE_COMMAND_RULE_ID]: { contentHash: expect.any(String), at: minutes(1).toISOString() },
    },
    held: held.held,
    waited: held.waited,
  });
  // A check that may have run waits a day like any derivation, then runs through the share
  // without proposing again.
  calls.length = 0;
  expect(await cycle(root, answering(calls), minutes(2))).toEqual({ status: "idle" });
  expect(calls).toEqual([]);
  expect(await cycle(root, answering(calls), minutes(24 * 60 + 1))).toMatchObject({
    status: "placed",
  });
  expect(calls).toEqual(["check"]);
});

it("drops a kept proposal whose check ran and placed nothing, so the retry proposes again (ADR-0743)", async () => {
  const root = await storeRepository();
  const calls: string[] = [];
  expect(await cycle(root, answering(calls, true), now)).toMatchObject({ status: "waiting" });
  const failedCheck: KnowledgeRuleScopeAsk = async ({ stage }) => {
    calls.push(stage);
    return { status: "failed" };
  };
  calls.length = 0;
  expect(await cycle(root, failedCheck, minutes(1))).toEqual({
    status: "not_placed",
    ruleId: STORE_COMMAND_RULE_ID,
    reason: "no_answer",
  });
  expect(calls).toEqual(["check"]);
  expect(await readKnowledgeRuleEnforcementState(root)).toEqual({
    attempts: {
      [STORE_COMMAND_RULE_ID]: { contentHash: expect.any(String), at: minutes(1).toISOString() },
    },
    held: {},
    waited: {},
  });
  calls.length = 0;
  expect(await cycle(root, answering(calls), minutes(24 * 60 + 1))).toMatchObject({
    status: "placed",
  });
  expect(calls).toEqual(["derive", "check"]);
});

// The resident's own enforcement cycle, cut while one of a rule's two calls runs (ADR-0769,
// ADR-1140): the cut says nothing about the rule, so it spends no attempt and loses no proposal.
// Only the provider process, the host admission database, and the delegation are stood in for.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { knowledgeRuleEnforcementCheckInstruction } from "@lervo/repository-knowledge";
import { KnowledgeProviderAvailabilityError } from "@lervo/repository-knowledge-compiler";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runKnowledgeRuleEnforcementCycle } from "../src/index.js";
import { readKnowledgeRuleEnforcementState } from "../src/knowledge-rule-enforcement-attempts.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./rule-store-fixture.js";

type Stage = "derive" | "check";
const provider = vi.hoisted(() => ({
  calls: [] as string[],
  /** The host gives no call a place, as while a foreground turn runs. */
  full: false,
  /** Runs as a call of the stage does, and may throw as the ended provider process would. */
  during: (_stage: string): void => {},
}));
vi.mock("../src/provider-admission.js", () => ({
  acquireKnowledgeProviderAdmission: async () =>
    provider.full ? null : { observationHash: `sha256:${"0".repeat(64)}`, release: async () => {} },
}));
vi.mock("../src/provider-failure-pause.js", () => ({ pauseKnowledgeProviderFailure: vi.fn() }));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: async (context: unknown) => context,
  backgroundProviderOptions: () => ({}),
}));
vi.mock("../src/change-review-host.js", () => ({ knowledgeReviewCallCeiling: vi.fn() }));
vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<object>()),
  createNoCapabilityProviderJsonRunner: async (options: { systemPrompt: string }) => ({
    resolve: async () => {
      const stage: Stage =
        options.systemPrompt === knowledgeRuleEnforcementCheckInstruction ? "check" : "derive";
      provider.calls.push(stage);
      provider.during(stage);
      return stage === "check"
        ? { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" }
        : proposal;
    },
  }),
}));

const proposal = {
  schemaVersion: 1,
  points: [{ point: "turn_words", check: "Each reply holds one craft standard." }],
  none: null,
  noMechanism: [],
};
const craft =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    classification:\n      - repository-scope\n---\n\n# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard.\n";

const roots: string[] = [];
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-enforcement-cut-"));
  roots.push(home);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", home);
  provider.calls = [];
  provider.full = false;
  provider.during = () => {};
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-08T02:00:00.000Z");
const nextMinute = new Date(now.getTime() + 60_000);

async function storeRepository(): Promise<string> {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(root, new Map([[STORE_COMMAND_RULE_ID, craft]]), home);
  return root;
}

async function cycle(root: string, at: Date, signal = new AbortController().signal) {
  const storage = await openProjectStorage(root);
  try {
    return await runKnowledgeRuleEnforcementCycle(
      { storage, provider: "claude", signal, liveWorkPending: async () => false, now: () => at },
      {
        openStore: (each) => openKnowledgeStoreStorage(each, { home }),
        readCiChecks: async () => [],
      },
    );
  } finally {
    await storage.close();
  }
}

/** A cycle whose resident stops while the call of `stage` runs. */
async function cutDuring(root: string, stage: Stage) {
  const stop = new AbortController();
  provider.during = (running) => {
    if (running !== stage) return;
    stop.abort();
    throw new Error("The provider process was ended.");
  };
  const result = await cycle(root, now, stop.signal);
  provider.during = () => {};
  return result;
}

it("spends no attempt of a rule whose proposal was cut, and asks for it again in the next cycle", async () => {
  const root = await storeRepository();
  expect(await cutDuring(root, "derive")).toEqual({
    status: "waiting",
    ruleId: STORE_COMMAND_RULE_ID,
  });
  const state = await readKnowledgeRuleEnforcementState(root);
  expect(state).toMatchObject({ attempts: {}, held: {} });
  expect(Object.keys(state.waited)).toEqual([STORE_COMMAND_RULE_ID]);

  expect(await cycle(root, nextMinute)).toMatchObject({ status: "placed" });
  expect(provider.calls).toEqual(["derive", "derive", "check"]);
});

it("keeps the proposal of a rule whose check was cut, and asks only for the check again", async () => {
  const root = await storeRepository();
  expect(await cutDuring(root, "check")).toMatchObject({ status: "waiting" });
  const state = await readKnowledgeRuleEnforcementState(root);
  expect(state.attempts).toEqual({});
  expect(state.held[STORE_COMMAND_RULE_ID]?.value).toEqual(proposal);

  // Cut again, now with the proposal kept from the cycle before.
  expect(await cutDuring(root, "check")).toMatchObject({ status: "waiting" });
  const again = await readKnowledgeRuleEnforcementState(root);
  expect(again.attempts).toEqual({});
  expect(again.held[STORE_COMMAND_RULE_ID]?.value).toEqual(proposal);

  expect(await cycle(root, nextMinute)).toMatchObject({ status: "placed" });
  expect(provider.calls).toEqual(["derive", "check", "check", "check"]);
});

it("spends no attempt of a call the host held back before it ran", async () => {
  const root = await storeRepository();
  provider.full = true;
  expect(await cycle(root, now)).toMatchObject({ status: "waiting" });
  expect((await readKnowledgeRuleEnforcementState(root)).attempts).toEqual({});
  expect(provider.calls).toEqual([]);
  provider.full = false;
  expect(await cycle(root, nextMinute)).toMatchObject({ status: "placed" });
});

it("still spends the attempt of a call the provider ran and then became unavailable for", async () => {
  const root = await storeRepository();
  provider.during = () => {
    throw new KnowledgeProviderAvailabilityError("quota", `sha256:${"0".repeat(64)}`, null);
  };
  expect(await cycle(root, now)).toEqual({
    status: "not_placed",
    ruleId: STORE_COMMAND_RULE_ID,
    reason: "no_answer",
  });
  expect(Object.keys((await readKnowledgeRuleEnforcementState(root)).attempts)).toEqual([
    STORE_COMMAND_RULE_ID,
  ]);
  provider.during = () => {};
  expect(await cycle(root, nextMinute)).toEqual({ status: "idle" });
});

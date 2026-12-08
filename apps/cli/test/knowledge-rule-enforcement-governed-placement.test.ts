// The resident's own enforcement cycle, with no `ask` stand-in: a text's first derivation reaches
// admission as a placement while a turn runs and the worker turn's one call is spent (ADR-0733,
// ADR-0743), so a team turn that never stops cannot hold it back. Only the provider process, the
// host admission database, and the delegation are stood in for.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { knowledgeRuleEnforcementCheckInstruction } from "@lervo/repository-knowledge";
import {
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  runKnowledgeRuleEnforcementCycle,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const seen = vi.hoisted(() => ({ purposes: [] as unknown[] }));
vi.mock("../../../packages/repository-knowledge-runtime/src/provider-admission.js", () => ({
  acquireKnowledgeProviderAdmission: vi.fn(async (input: { purpose?: unknown }) => {
    seen.purposes.push(input.purpose);
    return { observationHash: `sha256:${"0".repeat(64)}`, release: async () => {} };
  }),
}));
vi.mock("../../../packages/repository-knowledge-runtime/src/background-provider.js", () => ({
  admittedBackgroundContext: vi.fn(async (context: unknown) => context),
  backgroundProviderOptions: vi.fn(() => ({})),
}));
vi.mock("../../../packages/repository-knowledge-runtime/src/change-review-host.js", () => ({
  knowledgeReviewCallCeiling: vi.fn(),
}));
vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<object>()),
  // The provider proposes one turn-words point, and its independent check rejects none.
  createNoCapabilityProviderJsonRunner: vi.fn(async (options: { systemPrompt: string }) => ({
    resolve: async () =>
      options.systemPrompt === knowledgeRuleEnforcementCheckInstruction
        ? { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" }
        : {
            schemaVersion: 1,
            points: [{ point: "turn_words", check: "Each reply holds one craft standard." }],
            none: null,
            noMechanism: [],
          },
  })),
}));

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-enforcement-placement-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
  seen.purposes.length = 0;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const craft =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    classification:\n      - repository-scope\n---\n\n# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard.\n";

it("sends a rule's first enforcement proposal and check to admission as placements while a turn runs (ADR-0743)", async () => {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(root, new Map([[STORE_COMMAND_RULE_ID, craft]]), stateDirectory);
  const quantum = { remaining: 0 };
  const storage = await openProjectStorage(root);
  let result;
  try {
    result = await runKnowledgeRuleEnforcementCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => true,
        // Capture spent the worker turn's one provider call.
        providerQuantum: quantum,
        now: () => new Date("2026-12-08T02:00:00.000Z"),
      },
      {
        openStore: (each) => openKnowledgeStoreStorage(each, { home: stateDirectory }),
        readCiChecks: async () => [],
      },
    );
  } finally {
    await storage.close();
  }
  expect(seen.purposes).toEqual(["owner_rule_placement", "owner_rule_placement"]);
  expect(quantum.remaining).toBe(0);
  expect(result).toMatchObject({ status: "placed", ruleId: STORE_COMMAND_RULE_ID });
  const check = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    const profile = await readKnowledgeRuleProfile(
      check,
      readKnowledgeStore(check),
      STORE_COMMAND_RULE_ID,
    );
    expect(profile.enforcement).toMatchObject({
      points: [{ point: "turn_words", check: "Each reply holds one craft standard." }],
      by: "lervo",
    });
  } finally {
    await check.close();
  }
});

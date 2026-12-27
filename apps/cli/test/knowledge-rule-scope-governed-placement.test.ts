// The resident's own scope cycle, with no `ask` stand-in: the governed call reaches admission as a
// placement while the worker turn's one call is spent (ADR-0733). Only the provider process, the
// host admission database, and the delegation are stood in for.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  knowledgeRuleEveryReply,
  knowledgeRuleScopeCheckInstruction,
  sha256,
} from "@lervo/repository-knowledge";
import {
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  writeOwnerKnowledgeRule,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { markKnowledgeRuleTextForPlacement } from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-scope-attempts.js";

import { runKnowledgeRuleScopeCycle } from "../../../packages/repository-knowledge-runtime/src/knowledge-rule-scope-cycle.js";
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
  // The provider proposes `every_reply` with Korean, and its independent check agrees.
  createNoCapabilityProviderJsonRunner: vi.fn(async (options: { systemPrompt: string }) => {
    const checks = options.systemPrompt === knowledgeRuleScopeCheckInstruction;
    const value = checks
      ? { schemaVersion: 1, verdict: "agree", reasonIds: [], missedPaths: [] }
      : {
          schemaVersion: 1,
          reach: "every_reply",
          paths: [],
          actions: [],
          documents: [],
          language: { tag: "ko", quote: "All language in the conversation is Korean" },
          confidence: "high",
          probes: [],
        };
    return {
      resolveObserved: async () => ({
        value,
        usage: null,
        source: {
          provider: "claude",
          models: [checks ? "check-model" : "proposal-model"],
          cliVersion: "2.1.0 (Claude Code)",
        },
      }),
    };
  }),
}));

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-governed-placement-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
  seen.purposes.length = 0;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const koreanId = `rule_${"b".repeat(24)}`;
const header =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    classification:\n      - repository-scope\n---\n\n";
const craft = `${header}# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard.\n`;
const korean = `${header}# Conversation language is Korean\n\nAll language in the conversation is Korean, without exception.\n`;

it("sends a marked rule's proposal and check to admission as placements while the turn's call is spent (Bora, F2)", async () => {
  const root = await storeCommandRepository(roots, craft);
  await migrateRulesToStore(root, new Map([[STORE_COMMAND_RULE_ID, craft]]), stateDirectory);
  const store = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    await writeOwnerKnowledgeRule(store, {
      statementId: "kcan_captured",
      ruleId: koreanId,
      text: korean,
      supersedes: [],
    });
  } finally {
    await store.close();
  }
  await markKnowledgeRuleTextForPlacement(root, koreanId, sha256(new TextEncoder().encode(korean)));
  const quantum = { remaining: 0 };
  const storage = await openProjectStorage(root);
  let result;
  try {
    result = await runKnowledgeRuleScopeCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => true,
        // Capture spent the worker turn's one provider call.
        providerQuantum: quantum,
        now: () => new Date("2026-12-06T09:00:00.000Z"),
      },
      {
        readRepository: async () => ({
          map: { areas: [], documents: [] },
          trackedPaths: ["apps/cli/src/bin.ts"],
          head: "0".repeat(40),
          findTexts: async () => [],
        }),
      },
    );
  } finally {
    await storage.close();
  }
  // The marked rule's two calls reached admission as placements; the unmarked rule's call stopped
  // at the spent quantum and never asked.
  expect(seen.purposes).toEqual(["owner_rule_placement", "owner_rule_placement"]);
  expect(quantum.remaining).toBe(0);
  expect(result).toMatchObject({ status: "completed", derived: 1 });
  const check = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    const profile = await readKnowledgeRuleProfile(check, readKnowledgeStore(check), koreanId);
    expect(knowledgeRuleEveryReply(profile)).toBe(true);
    // The record names who gave each of the two answers it rests on.
    const told = { provider: "claude", cliVersion: "2.1.0 (Claude Code)" };
    expect(profile.scopeDerivation?.evidenceRefs).toHaveLength(2);
    expect(profile.scopeDerivation?.answeredBy).toEqual([
      { stage: "derive", ...told, models: ["proposal-model"] },
      { stage: "check", ...told, models: ["check-model"] },
    ]);
  } finally {
    await check.close();
  }
});

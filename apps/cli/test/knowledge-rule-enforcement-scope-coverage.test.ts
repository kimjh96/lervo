// A rule's profile covers its scope (ADR-0852 §2): every action the scope names needs a point that
// acts on it, or a point named in noMechanism. Lervo's cycle does not store a derived profile that
// leaves an action uncovered, decides again a profile it stored before that check, and a write that
// names a profile leaving one uncovered is refused with the actions it leaves.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleProfileItemId,
  serializeKnowledgeRuleProfile,
  sha256,
  type KnowledgeRuleEnforcementPointKind,
} from "@lervo/repository-knowledge";
import {
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  recordKnowledgeRuleEnforcements,
  runKnowledgeRuleEnforcementCycle,
  writeKnowledge,
  type KnowledgeRuleEnforcementCycleResult,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-enforcement-scope-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// The scope names push, which only tool_call and ci act on.
const pushRule =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    scope:\n      actions: [push]\n---\n\n# Run the pre-push check before every push\n\nRun the pre-push check before every push.\n";

async function storeRepository(): Promise<string> {
  const root = await storeCommandRepository(roots, pushRule);
  await migrateRulesToStore(root, new Map([[STORE_COMMAND_RULE_ID, pushRule]]), stateDirectory);
  return root;
}

/** Proposes one point of `kind`, and the independent check rejects none. */
function proposing(kind: KnowledgeRuleEnforcementPointKind): KnowledgeRuleScopeAsk {
  return async ({ stage }) =>
    stage === "check"
      ? {
          status: "answered",
          value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
        }
      : {
          status: "answered",
          value: {
            schemaVersion: 1,
            points: [{ point: kind, check: "Each push ran the pre-push check." }],
            none: null,
            noMechanism: [],
          },
        };
}

async function cycle(
  root: string,
  ask: KnowledgeRuleScopeAsk,
): Promise<KnowledgeRuleEnforcementCycleResult> {
  const storage = await openProjectStorage(root);
  try {
    return await runKnowledgeRuleEnforcementCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => new Date("2026-12-20T02:00:00.000Z"),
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

async function withStore<T>(
  root: string,
  use: (store: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>) => Promise<T>,
): Promise<T> {
  const store = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await use(store);
  } finally {
    await store.close();
  }
}

const stored = (root: string) =>
  withStore(
    root,
    async (store) =>
      (await readKnowledgeRuleProfile(store, readKnowledgeStore(store), STORE_COMMAND_RULE_ID))
        .enforcement,
  );

/** Writes a turn-words profile as Lervo stored one before ADR-0852, past the write's check. */
async function storeUncoveredProfile(root: string, by: "lervo" | "owner"): Promise<void> {
  await withStore(root, async (store) => {
    const ledger = readKnowledgeStore(store);
    const current = await readKnowledgeRuleProfile(store, ledger, STORE_COMMAND_RULE_ID);
    const bytes = serializeKnowledgeRuleProfile({
      ...current,
      enforcement: {
        basedOn: current.basedOn,
        points: [{ point: "turn_words", check: "The turn says the check ran." }],
        none: null,
        noMechanism: [],
        by,
        evidenceRefs: by === "lervo" ? [sha256("proposal"), sha256("check")] : [],
        decidedAt: "2026-12-10T00:00:00.000Z",
      },
    });
    const contentHash = sha256(bytes);
    const decision = await writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(canonicalJson({ seeded: contentHash })).slice(7, 31)}`,
        origin: by,
        baseVersion: ledger.version,
        afterRequestIds: [],
        changes: [
          {
            itemId: knowledgeRuleProfileItemId(STORE_COMMAND_RULE_ID),
            kind: "rule_profile" as const,
            contentHash,
          },
        ],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
      now: new Date("2026-12-10T00:00:00.000Z"),
      whileStoreAuthority: true,
    });
    expect(decision.outcome).toBe("publish");
  });
}

it("stores no derived profile that leaves a scope action with no point, and stores one that covers it (ADR-0852)", async () => {
  const root = await storeRepository();
  expect(await cycle(root, proposing("turn_words"))).toEqual({
    status: "not_placed",
    ruleId: STORE_COMMAND_RULE_ID,
    reason: "scope_uncovered",
  });
  expect(await stored(root)).toBeUndefined();

  const other = await storeRepository();
  expect(await cycle(other, proposing("tool_call"))).toMatchObject({ status: "placed" });
  expect(await stored(other)).toMatchObject({
    points: [{ point: "tool_call" }],
    by: "lervo",
  });
});

it("decides again a profile Lervo stored that leaves a scope action uncovered, and never the owner's (ADR-0852)", async () => {
  const root = await storeRepository();
  await storeUncoveredProfile(root, "lervo");
  expect(await cycle(root, proposing("tool_call"))).toMatchObject({
    status: "placed",
    ruleId: STORE_COMMAND_RULE_ID,
  });
  expect(await stored(root)).toMatchObject({ points: [{ point: "tool_call" }], by: "lervo" });

  const owned = await storeRepository();
  await storeUncoveredProfile(owned, "owner");
  expect(await cycle(owned, proposing("tool_call"))).toEqual({ status: "idle" });
  expect(await stored(owned)).toMatchObject({ points: [{ point: "turn_words" }], by: "owner" });
});

it("refuses a profile write that leaves a scope action uncovered, and stores one that names the gap (ADR-0852)", async () => {
  const root = await storeRepository();
  const write = (noMechanism: KnowledgeRuleEnforcementPointKind[]) =>
    withStore(root, (store) =>
      recordKnowledgeRuleEnforcements(store, {
        profiles: [
          {
            ruleId: STORE_COMMAND_RULE_ID,
            points: [{ point: "turn_words", check: "The turn says the check ran." }],
            none: null,
            noMechanism,
          },
        ],
        decider: { by: "owner" },
        now: new Date("2026-12-20T02:00:00.000Z"),
      }),
    );
  await expect(write([])).rejects.toThrow(
    "its scope names push, and no point acts on it; name a point that does, or name one in noMechanism",
  );
  expect(await stored(root)).toBeUndefined();
  expect((await write(["tool_call"])).stored).toHaveLength(1);
  expect(await stored(root)).toMatchObject({ noMechanism: ["tool_call"], by: "owner" });
});

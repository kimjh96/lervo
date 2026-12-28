// Where a rule is enforced follows what of it still holds (ADR-1068): when a sentence ends or holds
// again, the profile Lervo decided on the other sentences goes, and the resident decides it again.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it } from "vitest";

import { runKnowledgeRuleEnforcementCycle, type KnowledgeRuleScopeAsk } from "../src/index.js";
import { changeKnowledgeRule } from "../src/knowledge-rule-changes.js";
import { recordKnowledgeRuleEnforcements } from "../src/knowledge-rule-enforcement-write.js";
import {
  writeKnowledgeRuleEnding,
  writeKnowledgeRuleOverlap,
} from "../src/knowledge-rule-review-write.js";
import {
  reviewScene,
  ruleId,
  ruleText,
  type ReviewScene,
} from "./knowledge-rule-review-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
const RULE = ruleId("c");
const LATER = ruleId("d");
const OVER = "Keep the old hook until the new one ships.";
const HOLDS = "Never write under the archive folder.";
const ENDS_WHEN = "until the new one ships";
const EVIDENCE = `sha256:${"e".repeat(64)}`;
const start = Date.UTC(2026, 5, 2);
const minutes = (count: number) => new Date(start + count * 60_000);
let home = "";
let scene: ReviewScene;

beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-enforcement-parts-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
  scene = await reviewScene(roots, home);
  await scene.state(RULE, ruleText("The hook", OVER, HOLDS), minutes(-60).toISOString());
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const point = { point: "turn_words", check: "Each reply holds the rule." } as const;

/** One enforcement cycle; gives back what it asked about, as text. */
async function cycle(at: Date, during?: (request: string) => Promise<unknown>) {
  const asked: string[] = [];
  const ask: KnowledgeRuleScopeAsk = async ({ stage, request }) => {
    asked.push(JSON.stringify(request));
    if (stage === "check") {
      await during?.(JSON.stringify(request));
      return {
        status: "answered",
        value: { schemaVersion: 1, rejectedPoints: [], noneReason: "not_applicable" },
      };
    }
    return {
      status: "answered",
      value: { schemaVersion: 1, points: [point], none: null, noMechanism: [] },
    };
  };
  const storage = await openProjectStorage(scene.root);
  try {
    const result = await runKnowledgeRuleEnforcementCycle(
      {
        storage,
        provider: "claude",
        signal: new AbortController().signal,
        liveWorkPending: async () => false,
        now: () => at,
      },
      {
        openStore: (each) => openKnowledgeStoreStorage(each, { home }),
        readCiChecks: async () => [],
        ask: () => ask,
      },
    );
    return { result, asked };
  } finally {
    await storage.close();
  }
}

/** Runs cycles until every rule in the scene has a profile. */
async function placeAll() {
  for (let round = 0; round < 4; round += 1)
    if ((await cycle(minutes(round))).result.status === "idle") return;
  throw new Error("The scene's rules never all got a profile.");
}

const endPart = async () => {
  const { basedOn } = await scene.profile(RULE);
  await scene.store((store) =>
    writeKnowledgeRuleEnding(store, {
      root: scene.root,
      ruleId: RULE,
      contentHash: basedOn,
      decision: {
        kind: "ended_part",
        part: { sentences: [OVER], endsWhen: ENDS_WHEN, checkRef: EVIDENCE },
      },
      now: minutes(10),
    }),
  );
};

const ownerChange = (
  rule: string,
  toState: "active" | "retired",
  reason: "restored" | "owner_said",
  now: Date,
) =>
  scene.store((store) =>
    changeKnowledgeRule(store, {
      ruleId: rule,
      request: { kind: "state", toState, reason, by: "owner", evidenceRefs: [] },
      now,
    }),
  );

it("decides the profile again, told which sentence is over, and does not wait a day for it", async () => {
  await placeAll();
  expect((await scene.profile(RULE)).enforcement).toMatchObject({ by: "lervo", points: [point] });
  await endPart();
  expect((await scene.profile(RULE)).enforcement).toBeUndefined();
  const again = await cycle(minutes(11));
  expect(again.result).toMatchObject({ status: "placed", ruleId: RULE });
  expect(again.asked).toHaveLength(2);
  for (const request of again.asked) expect(request).toContain(`has ended (${ENDS_WHEN})`);
  expect((await scene.profile(RULE)).enforcement).toMatchObject({ points: [point] });
  expect((await cycle(minutes(12))).result).toEqual({ status: "idle" });
});

it("decides it again when the owner takes the whole rule back", async () => {
  await placeAll();
  await endPart();
  await cycle(minutes(11));
  await ownerChange(RULE, "active", "restored", minutes(12));
  expect((await scene.profile(RULE)).endedParts).toBeUndefined();
  expect((await scene.profile(RULE)).enforcement).toBeUndefined();
});

it("keeps a profile the owner decided", async () => {
  await placeAll();
  await scene.store((store) =>
    recordKnowledgeRuleEnforcements(store, {
      profiles: [{ ruleId: RULE, points: [], none: "policy", noMechanism: [] }],
      decider: { by: "owner" },
    }),
  );
  await endPart();
  expect((await scene.profile(RULE)).enforcement).toMatchObject({ by: "owner", none: "policy" });
});

it("stores no profile decided on sentences that ended meanwhile", async () => {
  let ended = false;
  let result: Awaited<ReturnType<typeof cycle>>["result"] = { status: "idle" };
  // Other rules of the scene may come first; the part ends while this rule's check runs.
  for (let round = 0; round < 4 && !ended; round += 1)
    ({ result } = await cycle(minutes(round), async (request) => {
      if (!request.includes(OVER)) return;
      await endPart();
      ended = true;
    }));
  expect(ended).toBe(true);
  expect(result).toMatchObject({ status: "dropped" });
  expect(await scene.profile(RULE)).toMatchObject({ endedParts: [{ sentences: [OVER] }] });
  expect((await scene.profile(RULE)).enforcement).toBeUndefined();
});

it("decides it again when the later rule that took a sentence's place ends, and when it is back", async () => {
  const text = ruleText("The new hook", "The old hook goes today.");
  await scene.state(LATER, text, minutes(-30).toISOString());
  const newer = { ruleId: LATER, contentHash: (await scene.profile(LATER)).basedOn };
  const { basedOn } = await scene.profile(RULE);
  await scene.store((store) =>
    writeKnowledgeRuleOverlap(store, {
      root: scene.root,
      newer,
      olderRuleId: RULE,
      supersedes: [],
      replacedParts: [
        { ruleId: RULE, olderContentHash: basedOn, sentences: [OVER], checkRef: EVIDENCE },
      ],
      now: minutes(-20),
    }),
  );
  await placeAll();
  const whileReplaced = await scene.profile(RULE);
  expect(whileReplaced.enforcement?.decidedOn).toContain(basedOn);

  await ownerChange(LATER, "retired", "owner_said", minutes(20));
  // The older rule's own profile is untouched, so only the later rule's state tells it changed.
  expect((await scene.profile(RULE)).enforcement).toEqual(whileReplaced.enforcement);
  const again = await cycle(minutes(21));
  expect(again.result).toMatchObject({ status: "placed", ruleId: RULE });
  for (const request of again.asked) expect(request).not.toContain(LATER);
  expect((await scene.profile(RULE)).enforcement).not.toHaveProperty("decidedOn");
  expect((await cycle(minutes(22))).result).toEqual({ status: "idle" });

  await ownerChange(LATER, "active", "restored", minutes(23));
  const back = await cycle(minutes(24));
  expect(back.result).toMatchObject({ status: "placed", ruleId: RULE });
  expect(back.asked[0]).toContain(LATER);
  expect((await scene.profile(RULE)).enforcement?.decidedOn).toBe(
    whileReplaced.enforcement?.decidedOn,
  );
});

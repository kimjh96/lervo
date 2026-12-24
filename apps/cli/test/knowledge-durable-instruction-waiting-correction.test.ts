import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { readEffectNotices } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { listDurableInstructionCandidates } from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  readRuleSource,
  readStoreInstructionPlanning,
  recordOwnerTurn,
} from "@lervo/repository-knowledge-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyDurableInstructionCandidate } from "../src/durable-instruction-apply.js";
import { applyStoredInstructionCandidates } from "../src/durable-instruction-auto-apply.js";
import { runCli } from "../src/main.js";
import {
  committedRepository,
  CORRECTED,
  correctionScene,
  FIRST_SENTENCE,
  instruction,
  intake,
  LATER,
  LONG_AGO,
  NARROW,
  OTHER,
  OTHER_WORDS,
  pathOf,
  REQUEST,
  storedRule,
  storeRepository,
  WORDS,
} from "./owner-rule-correction-fixture.js";

// ADR-0938: words said earlier only ever take the place of the rule they came from. A correction
// can wait to be applied while the rules change, and what it gives may be a rule that was ended.

/** Makes intake's own apply fail, as an unavailable store does, so its candidate waits. */
const gate = vi.hoisted(() => ({ fail: false, rulesChangeLate: false }));
vi.mock("../src/durable-instruction-apply.js", async (original) => {
  const module = await original<typeof import("../src/durable-instruction-apply.js")>();
  return {
    ...module,
    applyDurableInstructionCandidate: async (
      input: Parameters<typeof module.applyDurableInstructionCandidate>[0],
    ) => {
      if (gate.fail) throw new Error("unavailable");
      return module.applyDurableInstructionCandidate(input);
    },
  };
});

/** Makes the plan's own check pass, as it does when the rules change just before the write. */
vi.mock(
  "../../../packages/repository-knowledge-runtime/src/durable-instruction-restatement-stop.js",
  async (original) => {
    const module =
      await original<
        typeof import("../../../packages/repository-knowledge-runtime/src/durable-instruction-restatement-stop.js")
      >();
    return {
      ...module,
      restatementStop: async (input: Parameters<typeof module.restatementStop>[0]) =>
        gate.rulesChangeLate ? null : module.restatementStop(input),
    };
  },
);

correctionScene();
beforeEach(() => {
  gate.fail = false;
  gate.rulesChangeLate = false;
});

const SECOND = instruction("Every decision is the agent's", "The agent decides everything.");

const correct = (root: string, ruleId: string, rule = CORRECTED) =>
  intake(root, { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: ruleId }, rule);

/** A correction of `ruleId` that is stored and waits to be applied; returns the rule it gives. */
async function waitingCorrection(root: string, ruleId: string, rule = CORRECTED): Promise<string> {
  gate.fail = true;
  const waiting = await correct(root, ruleId, rule);
  gate.fail = false;
  expect(waiting.result, waiting.stderr).toMatchObject({ status: "stored" });
  return waiting.result!.ruleId!;
}

async function retire(root: string, ruleId: string): Promise<void> {
  const words = `Drop the rule ${ruleId}.`;
  await recordOwnerTurn(root, {
    turn: words,
    precedingAgentTurn: null,
    messageId: `msg_${"e".repeat(24)}`,
    now: new Date(),
  });
  const output: string[] = [];
  const io = {
    cwd: root,
    stdout: (line: string) => output.push(line),
    stderr: (line: string) => output.push(line),
  };
  const args = ["--provider", "codex", "--owner-words", words, "--json"];
  const exitCode = await runCli(["knowledge", "instruction", "retire", ruleId, ...args], io, {
    crossCheckDurableInstruction: async () => ({ verdict: "agree", reasonIds: [] }),
  });
  expect(exitCode, output.join("")).toBe(0);
}

async function inForce(root: string, ruleId: string): Promise<boolean> {
  const store = await readStoreInstructionPlanning(root);
  if (store !== null) return (await store.readTarget(pathOf(ruleId))) !== null;
  return readFile(resolve(root, pathOf(ruleId)), "utf8").then(
    () => true,
    () => false,
  );
}

const applyWaiting = (root: string) =>
  applyStoredInstructionCandidates({ repositoryRoot: root, now: () => new Date() });

const stoppedNotices = async (root: string) =>
  (await readEffectNotices(root)).filter(
    (notice) => notice.effect === "owner_rule_restatement_not_applied",
  );

describe.each([
  ["the repository", committedRepository],
  ["the knowledge store", storeRepository],
])("a correction that waits, or gives an ended rule, in %s (ADR-0938)", (_place, repository) => {
  it("applies a waiting correction while its rule is in force", async () => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const corrected = await waitingCorrection(root, narrow);

    expect(await applyWaiting(root)).toMatchObject({ applied: 1, deferred: 0 });

    expect(await inForce(root, narrow)).toBe(false);
    expect(await inForce(root, corrected)).toBe(true);
    expect(await stoppedNotices(root)).toEqual([]);
  });

  it("settles a waiting correction whose rule was retired, without a rule", async () => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const corrected = await waitingCorrection(root, narrow);
    await retire(root, narrow);

    // It is neither applied nor left for later, and says why after the fact.
    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 0 });

    expect(await inForce(root, narrow)).toBe(false);
    expect(await inForce(root, corrected)).toBe(false);
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
    expect(await readRuleSource(root, corrected)).toBeNull();
    expect(await stoppedNotices(root)).toEqual([
      expect.objectContaining({
        targets: expect.arrayContaining([corrected, narrow]),
        reason: expect.stringContaining("restated_rule_not_in_force"),
      }),
    ]);
  });

  it("keeps one rule when a second correction was applied first", async () => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const waiting = await waitingCorrection(root, narrow);
    const second = await correct(root, narrow, SECOND);
    expect(second.result, second.stderr).toMatchObject({ status: "applied" });

    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 0 });

    expect(await inForce(root, waiting)).toBe(false);
    expect(await inForce(root, second.result!.ruleId!)).toBe(true);
    expect(await readRuleSource(root, second.result!.ruleId!)).not.toBeNull();
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
  });

  it("settles a waiting correction whose own rule was ended meanwhile", async () => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const waiting = await waitingCorrection(root, narrow, OTHER);
    // The owner states that very rule and then ends it, while the correction waits.
    expect(await storedRule(root, OTHER_WORDS, OTHER, LATER)).toBe(waiting);
    await retire(root, waiting);

    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 0 });

    expect(await inForce(root, waiting)).toBe(false);
    expect(await inForce(root, narrow)).toBe(true);
    expect(await readRuleSource(root, narrow)).not.toBeNull();
    expect((await stoppedNotices(root)).map((notice) => notice.reason)).toEqual([
      expect.stringContaining("restates_inactive_rule"),
    ]);
  });

  it("keeps the source another waiting correction still needs", async () => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const other = await storedRule(root, WORDS, SECOND, LATER);
    const given = await waitingCorrection(root, narrow);
    // The words of the second rule give the same rule, so both wait to bring it in force.
    expect(await waitingCorrection(root, other)).toBe(given);
    await retire(root, narrow);
    const waiting = await listDurableInstructionCandidates(root);
    const stopped = waiting.find((candidate) => candidate.restates === pathOf(narrow))!;

    expect(
      await applyDurableInstructionCandidate({
        repositoryRoot: root,
        candidateId: stopped.candidateId,
        now: new Date(),
      }),
    ).toMatchObject({ status: "not_applied", reasonId: "restated_rule_not_in_force" });

    expect(await readRuleSource(root, given)).not.toBeNull();
    expect(await applyWaiting(root)).toMatchObject({ applied: 1, deferred: 0 });
    expect(await inForce(root, given)).toBe(true);
    expect(await inForce(root, other)).toBe(false);
    expect(await readRuleSource(root, given)).not.toBeNull();
  });

  it.each(["retired", "superseded"])(
    "holds a correction that gives a rule that was %s",
    async (ending) => {
      const root = await repository();
      const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
      const ended = await storedRule(root, OTHER_WORDS, OTHER, LATER);
      if (ending === "retired") await retire(root, ended);
      else {
        const replacing = await intake(
          root,
          { request: REQUEST, ownerWords: [OTHER_WORDS], corrects: ended },
          instruction("Commit messages in English", "Commit messages are written in English."),
        );
        expect(replacing.result, replacing.stderr).toMatchObject({ status: "applied" });
      }
      expect(await inForce(root, ended)).toBe(false);

      const held = await correct(root, narrow, OTHER);

      expect(held.result, held.stderr).toMatchObject({
        status: "held",
        ruleId: null,
        reasonIds: expect.arrayContaining(["restates_inactive_rule"]),
      });
      // It stops before the check, which knows nothing of the ended rule.
      expect(held.checked).toEqual([]);
      expect(await inForce(root, ended)).toBe(false);
      expect(await inForce(root, narrow)).toBe(true);
    },
  );
});

it("says at intake that the corrected rule went out of force before the apply", async () => {
  const root = await committedRepository();
  const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
  const late = await intake(
    root,
    { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
    CORRECTED,
    async () => {
      // The owner ends the rule while the correction is being checked.
      await retire(root, narrow);
      return { verdict: "agree", reasonIds: [] };
    },
  );
  expect(late.result, late.stderr).toMatchObject({
    status: "not_stored",
    ruleId: null,
    reasonIds: expect.arrayContaining(["restated_rule_not_in_force"]),
  });
  expect(await inForce(root, narrow)).toBe(false);
});

describe("in the knowledge store (ADR-0938)", () => {
  it("keeps the source of a rule that is only dormant", async () => {
    const root = await storeRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const waiting = await waitingCorrection(root, narrow, OTHER);
    expect(await storedRule(root, OTHER_WORDS, OTHER, LATER)).toBe(waiting);
    const storage = await openKnowledgeStoreStorage(root, {
      home: process.env.LERVO_USER_STATE_DIRECTORY!,
    });
    try {
      await changeKnowledgeRule(storage, {
        ruleId: waiting,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
    } finally {
      await storage.close();
    }

    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 0 });

    // It is not brought back, but its scope may match again, and then it still has its words.
    expect(await inForce(root, waiting)).toBe(false);
    expect(await readRuleSource(root, waiting)).not.toBeNull();
    expect(await inForce(root, narrow)).toBe(true);
  });

  it("leaves a correction queued when its rule is retired just before the write", async () => {
    const root = await storeRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const corrected = await waitingCorrection(root, narrow);
    await retire(root, narrow);

    gate.rulesChangeLate = true;
    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 1 });
    expect(await inForce(root, corrected)).toBe(false);
    expect(await listDurableInstructionCandidates(root)).toHaveLength(1);

    // The next cycle plans it on the rules as they are, and settles it.
    gate.rulesChangeLate = false;
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    expect(await applyWaiting(root)).toMatchObject({ applied: 0, deferred: 0 });
    expect(await inForce(root, corrected)).toBe(false);
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
  });
});

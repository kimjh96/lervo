import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { GroundedDurableInstruction, ReplacedRuleText } from "@lervo/repository-knowledge";
import {
  readRuleSource,
  readStoreInstructionPlanning,
  recordOwnerTurn,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatIntake } from "../src/knowledge-durable-instruction-command.js";
import type { DurableInstructionIntakeResult } from "../src/durable-instruction-intake.js";
import { runCli } from "../src/main.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

// ADR-0936: a rule that misstates the owner's words is corrected from the words kept beside it,
// however long ago the owner said them.

const DAY_MS = 24 * 60 * 60 * 1_000;
const LONG_AGO = new Date(Date.now() - 30 * DAY_MS);
const LATER = new Date(Date.now() - 20 * DAY_MS);
const WORDS = "You make every decision. Tell me only what you decided.";
const FIRST_SENTENCE = "You make every decision.";
const OTHER_WORDS = "Write every commit message in English.";

const instruction = (
  title: string,
  statement: string,
  more: Partial<GroundedDurableInstruction> = {},
): GroundedDurableInstruction => ({
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title,
  statement,
  exceptions: [],
  risk: "low",
  conflict: "none",
  confidence: "high",
  reasonIds: ["explicit_repository_rule"],
  ...more,
});

/** The stored rule narrows the words to product decisions. */
const NARROW = instruction("The agent decides the product", "The agent makes product decisions.");
const CORRECTED = instruction(
  "The agent makes every decision",
  "The agent makes every decision. Tell me only what you decided.",
);
const OTHER = instruction("English commits", OTHER_WORDS);

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const home = await mkdtemp(resolve(tmpdir(), "lervo-correction-state-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(async () => {
  vi.useRealTimers();
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fileRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-correction-"));
  roots.push(root);
  expect(await runCli(["init"], { cwd: root, stdout: () => {}, stderr: () => {} })).toBe(0);
  return root;
}

async function storeRepository(): Promise<string> {
  const text = "# Keep notes short\n\nKeep each note under a page.\n";
  const root = await storeCommandRepository(roots, text);
  await migrateRulesToStore(
    root,
    new Map([[STORE_COMMAND_RULE_ID, text]]),
    process.env.LERVO_USER_STATE_DIRECTORY!,
  );
  return root;
}

interface Checked {
  ownerText: string;
  ownerTextOmitted?: boolean;
  corrects?: ReplacedRuleText;
  replaces?: readonly ReplacedRuleText[];
  laterRules?: readonly ReplacedRuleText[];
}
type Verdict = { verdict: "agree" | "disagree" | "unclear"; reasonIds: string[] };

async function intake(
  root: string,
  body: Record<string, unknown>,
  grounded: GroundedDurableInstruction,
  crossCheck: () => Promise<Verdict> = async () => ({ verdict: "agree", reasonIds: [] }),
) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const notes: string[][] = [];
  const checked: Checked[] = [];
  const exitCode = await runCli(
    ["knowledge", "instruction", "intake", "--provider", "codex", "--stdin", "--json"],
    {
      cwd: root,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
      stdin: async () => JSON.stringify({ schemaVersion: 1, ...body }),
    },
    {
      groundProductionRequest: async (input) => {
        notes.push((input.resolutionContext?.priorTurns ?? []).map((turn) => turn.text));
        return {
          proposal: {
            schemaVersion: 1,
            requestDigest: `sha256:${"a".repeat(64)}`,
            resolver: {
              kind: "provider_adapter",
              providerId: input.provider,
              resultDigest: `sha256:${"b".repeat(64)}`,
            },
            ambiguityReasons: [],
            durableInstruction: grounded,
          } as never,
          decision: {
            schemaVersion: 1,
            status: "ready",
            workflowId: "knowledge.instruction.intake",
            effectIds: ["repository.change"],
            capabilityIds: [],
            providerIds: [input.provider],
            authority: "repository_write",
            sourceClasses: ["repository_state"],
            subjectIds: [],
            retrievalQueries: [],
            reasons: [],
          } as never,
        };
      },
      crossCheckDurableInstruction: async (input) => {
        checked.push(input);
        return crossCheck();
      },
    },
  );
  const result =
    stdout.length === 0 ? null : (JSON.parse(stdout.join("")) as DurableInstructionIntakeResult);
  return { exitCode, stderr: stderr.join(""), notes, checked, result };
}

/** Stores a rule from words the owner said at `saidAt`, and returns to today. */
async function storedRule(
  root: string,
  words: string,
  rule: GroundedDurableInstruction,
  saidAt: Date,
): Promise<string> {
  vi.setSystemTime(saidAt);
  await recordOwnerTurn(root, {
    turn: words,
    precedingAgentTurn: null,
    messageId: `message-${saidAt.getTime()}`,
    now: saidAt,
  });
  const stored = await intake(root, { request: words, ownerWords: [words] }, rule);
  expect(stored.result, stored.stderr).toMatchObject({ status: "applied" });
  vi.setSystemTime(LONG_AGO.getTime() + 30 * DAY_MS);
  return stored.result!.ruleId!;
}

const pathOf = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;
const REQUEST = "The stored rule covers product decisions only; the owner said every decision.";

describe("correcting an owner rule from the words kept beside it (ADR-0936)", () => {
  it.each([
    ["the repository", fileRepository],
    ["the knowledge store", storeRepository],
  ])("replaces the rule in %s from month-old words", async (_place, repository) => {
    const root = await repository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const other = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const before = await readRuleSource(root, narrow);

    const corrected = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      // The classifier also names a rule the words never spoke of; it is not touched.
      { ...CORRECTED, operation: "replace", replaces: [pathOf(other)] },
    );

    expect(corrected.result, corrected.stderr).toMatchObject({
      status: "applied",
      replacedPaths: [pathOf(narrow)],
      heldReplacementPaths: [],
    });
    // Grounding is told of the rule and of what the agent says is wrong, beside the words.
    expect(corrected.notes[0]).toHaveLength(2);
    expect(corrected.notes[0]![0]).toContain("The agent makes product decisions.");
    expect(corrected.notes[0]![1]).toContain(REQUEST);
    // The check gets every kept word, and the rule as the one corrected, not one the words end.
    expect(corrected.checked).toHaveLength(1);
    expect(corrected.checked[0]).toMatchObject({
      ownerText: WORDS,
      ownerTextOmitted: true,
      replaces: [],
      corrects: { path: pathOf(narrow) },
    });
    expect(corrected.checked[0]!.corrects!.text).toContain("The agent makes product decisions.");
    // The new rule rests on the same words, said when they were.
    const after = await readRuleSource(root, corrected.result!.ruleId!);
    expect(after).toMatchObject({
      ownerWords: before!.ownerWords,
      messages: before!.messages,
      sentences: [
        { text: "The agent makes every decision", label: "checked_wording", message: null },
        { text: "Tell me only what you decided", label: "owner_words", message: 0 },
      ],
    });
    expect(after!.messages[0]!.saidAt).toBe(LONG_AGO.toISOString());
    // The old rule is out of force with its source.
    expect(await readRuleSource(root, narrow)).toBeNull();
    expect(await readRuleSource(root, other)).not.toBeNull();
    const store = await readStoreInstructionPlanning(root);
    if (store !== null) {
      expect(await store.readTarget(pathOf(narrow))).toBeNull();
      expect(await store.readTarget(pathOf(other))).not.toBeNull();
    }
    // Its words can correct it no more.
    const again = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
    );
    expect(again.result).toMatchObject({
      status: "not_stored",
      reasonIds: ["corrected_rule_not_in_force"],
    });
    expect(again.checked).toEqual([]);
  });

  it("takes the words kept beside a rule for that rule only", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const other = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    for (const [body, reasonId] of [
      [{ ownerWords: [FIRST_SENTENCE] }, "owner_words_not_found"],
      [{ ownerWords: [FIRST_SENTENCE], corrects: other }, "owner_words_not_found"],
      [{ ownerWords: ["You make no decision."], corrects: narrow }, "owner_words_not_found"],
      [{ ownerWords: ["You make every"], corrects: narrow }, "owner_words_partial"],
      [{ corrects: narrow }, "owner_words_missing"],
    ] as const) {
      const refused = await intake(root, { request: REQUEST, ...body }, CORRECTED);
      expect(refused.exitCode).toBe(1);
      expect(refused.result, refused.stderr).toMatchObject({ ruleId: null, reasonIds: [reasonId] });
      expect(refused.checked).toEqual([]);
    }
    expect(await readRuleSource(root, narrow)).not.toBeNull();
    const malformed = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: "rule_x" },
      CORRECTED,
    );
    expect(malformed.result).toBeNull();
    expect(malformed.exitCode).not.toBe(0);
  });

  it("holds a correction that contradicts what the owner said since", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const later = await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const refused = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
      async () => ({ verdict: "disagree", reasonIds: ["later_owner_words_conflict"] }),
    );
    expect(refused.result).toMatchObject({
      status: "held",
      reasonIds: expect.arrayContaining(["later_owner_words_kept"]),
    });
    expect(refused.checked[0]!.laterRules!.map((rule) => rule.path)).toEqual([pathOf(later)]);
    expect(await readRuleSource(root, narrow)).not.toBeNull();
  });

  it("stops a correction that would not replace the rule, with its reason", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    await storedRule(root, OTHER_WORDS, OTHER, LATER);
    const scoped = { ...CORRECTED, scope: { kind: "paths" as const, paths: ["apps/cli"] } };
    for (const [rule, status, reasonId] of [
      [NARROW, "not_stored", "restatement_unchanged"],
      [OTHER, "held", "restates_another_rule"],
      [scoped, "held", "restated_rule_not_replaced"],
    ] as const) {
      const stopped = await intake(
        root,
        { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
        rule,
      );
      expect(stopped.result, stopped.stderr).toMatchObject({
        status,
        ruleId: null,
        reasonIds: expect.arrayContaining([reasonId]),
      });
      expect(stopped.checked).toEqual([]);
      expect(await readRuleSource(root, narrow)).not.toBeNull();
    }
  });

  it("never leaves a correction to the background queue, which cannot keep the rule it names", async () => {
    const root = await fileRepository();
    const narrow = await storedRule(root, WORDS, NARROW, LONG_AGO);
    const unfinished = await intake(
      root,
      { request: REQUEST, ownerWords: [FIRST_SENTENCE], corrects: narrow },
      CORRECTED,
      async () => {
        throw new Error("unavailable");
      },
    );
    expect(unfinished.result).toMatchObject({
      status: "not_stored",
      captureId: null,
      reasonIds: expect.arrayContaining(["correction_not_queued", "cross_check_unavailable"]),
    });
    expect(formatIntake(unfinished.result!, null)).toContain("submit the correction again");
  });
});

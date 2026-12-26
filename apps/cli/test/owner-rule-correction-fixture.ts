// The rules, the owner's words, and the intake that tests of a correction share (ADR-0938): a
// provider that grounds the rule a test gives it, in a repository of files or a knowledge store.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type {
  EarlierOwnerTurn,
  GroundedDurableInstruction,
  ReplacedRuleText,
  RuleComparison,
} from "@lervo/repository-knowledge";
import { recordOwnerTurn, type KnowledgeRuleScopeAsk } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, vi } from "vitest";

import type { DurableInstructionIntakeResult } from "../src/durable-instruction-intake.js";
import { runCli } from "../src/main.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const execute = promisify(execFile);
export const DAY_MS = 24 * 60 * 60 * 1_000;
export const LONG_AGO = new Date(Date.now() - 30 * DAY_MS);
export const LATER = new Date(Date.now() - 20 * DAY_MS);
export const WORDS = "You make every decision. Tell me only what you decided.";
export const FIRST_SENTENCE = "You make every decision.";
export const OTHER_WORDS = "Write every commit message in English.";

export const instruction = (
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
export const NARROW = instruction(
  "The agent decides the product",
  "The agent makes product decisions.",
);
export const CORRECTED = instruction(
  "The agent makes every decision",
  "The agent makes every decision. Tell me only what you decided.",
);
export const OTHER = instruction("English commits", OTHER_WORDS);

const roots: string[] = [];

/** Gives each test of the calling file its own user state and a clock it can set. */
export function correctionScene(): void {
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
}

export async function fileRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-correction-"));
  roots.push(root);
  expect(await runCli(["init"], { cwd: root, stdout: () => {}, stderr: () => {} })).toBe(0);
  return root;
}

/** The same as `fileRepository`, with its history: a rule applied there is committed. */
export async function committedRepository(): Promise<string> {
  const root = await fileRepository();
  const git = (...args: string[]) => execute("git", ["-C", root, ...args]);
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Owner");
  await git("config", "user.email", "o@lervo.invalid");
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture");
  return root;
}

export async function storeRepository(): Promise<string> {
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
  earlierTurns?: readonly EarlierOwnerTurn[];
  ownerTextOmitted?: boolean;
  corrects?: ReplacedRuleText;
  replaces?: readonly ReplacedRuleText[];
  laterRules?: readonly ReplacedRuleText[];
}
type Verdict = {
  verdict: "agree" | "disagree" | "unclear";
  reasonIds: string[];
  comparison?: RuleComparison;
};

export async function intake(
  root: string,
  body: Record<string, unknown>,
  grounded: GroundedDurableInstruction,
  crossCheck: () => Promise<Verdict> = async () => ({ verdict: "agree", reasonIds: [] }),
  /** Answers the checks intake asks of a model besides that one; none is available without it. */
  askRules?: KnowledgeRuleScopeAsk,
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
      ...(askRules === undefined ? {} : { askKnowledgeRuleScope: () => askRules }),
    },
  );
  const result =
    stdout.length === 0 ? null : (JSON.parse(stdout.join("")) as DurableInstructionIntakeResult);
  return { exitCode, stderr: stderr.join(""), notes, checked, result };
}

/** The ID of the message the owner sent at that time, in the shape the queue accepts. */
export const messageIdAt = (saidAt: Date) =>
  `msg_${saidAt.getTime().toString(16).padStart(24, "0")}`;

/** Stores a rule from words the owner said at `saidAt`, and returns to today. */
export async function storedRule(
  root: string,
  words: string,
  rule: GroundedDurableInstruction,
  saidAt: Date,
  /** `current` when the rule is in force already, so the owner states it again. */
  status: "applied" | "current" = "applied",
  /** The agent the owner wrote them to; none when that is unknown. */
  addressedAgentId?: string,
): Promise<string> {
  vi.setSystemTime(saidAt);
  await recordOwnerTurn(root, {
    turn: words,
    precedingAgentTurn: null,
    messageId: messageIdAt(saidAt),
    ...(addressedAgentId === undefined ? {} : { addressedAgentId }),
    now: saidAt,
  });
  const stored = await intake(root, { request: words, ownerWords: [words] }, rule);
  expect(stored.result, stored.stderr).toMatchObject({ status });
  vi.setSystemTime(LONG_AGO.getTime() + 30 * DAY_MS);
  return stored.result!.ruleId!;
}

export const pathOf = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;
export const REQUEST =
  "The stored rule covers product decisions only; the owner said every decision.";

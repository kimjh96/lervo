// ADR-0979: the background reading of a message sees the rules already stored from that message.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  generatedRulePath,
  listDurableInstructionCandidates,
  MAXIMUM_SAME_WORDS_RULES,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { applyDurableInstructionCandidate } from "../src/durable-instruction-apply.js";
import {
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
} from "../src/instruction-capture-queue.js";
import { ruleSourceCheck } from "../src/instruction-capture-rule-check.js";
import { readRuleSource, recordRuleSource } from "../src/instruction-capture-rule-source.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import {
  MAXIMUM_ASSESSMENTS_PER_HOUR,
  readInstructionCaptureState,
} from "../src/instruction-capture-state.js";
import { fixture } from "./fixture.js";

const execute = promisify(execFile);
const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);
const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const CYCLE_COMPLETED = "knowledge.instruction_capture.cycle.completed";
const SAME_WORDS = "owner_rule_same_words_check";
const MESSAGE = `msg_${"1".repeat(24)}`;
const ANOTHER_MESSAGE = `msg_${"2".repeat(24)}`;
/** What the fixture provider reports for one call. */
const CHECK_TOKENS = 1_050;
const RETRY_AFTER_MS = 5 * 60 * 1_000;
/** The attempts a turn gets before it is dropped. */
const ATTEMPTS = 3;
const HOUR_MS = 60 * 60 * 1_000;

const FIRST = { title: "Limit screen tests", statement: "Stop a screen test after one minute." };
const AGAIN = { title: "One minute a test", statement: "A screen test may run for one minute." };
const OTHER = { title: "Write in English", statement: "Write every commit message in English." };

type PlannedRule = typeof FIRST & { operation?: "replace"; replaces?: string[] };

const fixtures: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A checkout whose provider answers each reading of a message with the rule the test names. */
async function scene() {
  const base = await fixture(true, false, false, 0, 4);
  fixtures.push(base);
  const directory = resolve(base.directory, "capture-provider");
  await mkdir(directory, { recursive: true });
  const executable = resolve(directory, "claude");
  await copyFile(fixtureProvider, executable);
  await execute("chmod", ["0700", executable]);
  const answers: Record<string, unknown> = {};
  /** The cycle's own answer, with the covered turns only its completion event counts. */
  const cycle = async (now = new Date()) => {
    const before = new Set(base.events.list({ limit: 1_000 }).map(({ eventId }) => eventId));
    const result = await runInstructionCaptureCycle({
      storage: base.storage,
      provider: "claude",
      executable,
      admissionDirectory: base.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      now: () => now,
    });
    const completed = base.events
      .list({ limit: 1_000 })
      .find(({ eventId, type }) => !before.has(eventId) && type === CYCLE_COMPLETED);
    // A cycle that settled no turn records no completion.
    const { coveredCount = 0 } = (completed?.payload ?? {}) as { coveredCount?: number };
    return { ...result, coveredCount };
  };
  return {
    root: base.root,
    cycle,
    sameWords: (plan: unknown) =>
      writeFile(resolve(directory, "same-words-plan.json"), JSON.stringify(plan)),
    /** Reads a rule from one part of the message `messageId`. */
    async reads(rule: PlannedRule, messageId = MESSAGE, now = new Date()) {
      const ownerTurn = `${rule.statement} (${messageId})`;
      answers[digest(ownerTurn)] = {
        crossCheck: "agree",
        response: {
          schemaVersion: 1,
          captureClass: "durable_instruction",
          durableInstruction: {
            disposition: "canonical",
            speechAct: "directive",
            authority: "explicit_user",
            durability: "repository",
            operation: "add",
            scope: { kind: "repository", paths: [] },
            ...rule,
            exceptions: [],
            risk: "low",
            conflict: "none",
            confidence: "high",
            reasonIds: ["owner_stated_repository_rule"],
          },
          coveredBy: null,
          decision: null,
          reasonIds: [],
        },
      };
      await writeFile(resolve(directory, "instruction-capture-plan.json"), JSON.stringify(answers));
      await enqueueInstructionCapture({
        repositoryRoot: base.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        conversation: null,
        messageId,
        now,
      });
      return cycle(now);
    },
    async checks() {
      const log = await readFile(resolve(directory, "instruction-capture-calls.jsonl"), "utf8");
      return log
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter(({ task }) => task === SAME_WORDS);
    },
    waiting: () => listDurableInstructionCandidates(base.root),
    async apply() {
      const [candidate] = await listDurableInstructionCandidates(base.root);
      await applyDurableInstructionCandidate({
        repositoryRoot: base.root,
        candidateId: candidate!.candidateId,
        now: new Date(),
      });
      return candidate!.ruleId;
    },
  };
}

describe("a rule another rule from the same message already states (ADR-0979)", () => {
  it("is not stored beside a rule in force, and the turn names that rule", async () => {
    const f = await scene();
    await f.reads(FIRST);
    const ruleId = await f.apply();
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title } });

    expect(await f.reads(AGAIN)).toMatchObject({ coveredCount: 1, instructionCandidateCount: 0 });
    expect(await f.waiting()).toEqual([]);
    expect((await readInstructionCaptureState(f.root)).assessed.at(-1)).toMatchObject({
      statedBy: ruleId,
    });
    expect(await f.checks()).toEqual([{ task: SAME_WORDS, storedRuleCount: 1, ruleIdSent: false }]);
  });

  it("is not stored beside a rule that still waits to be applied", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title } });

    expect(await f.reads(AGAIN)).toMatchObject({ coveredCount: 1 });
    expect((await f.waiting()).map(({ instruction }) => instruction.title)).toEqual([FIRST.title]);
  });

  it("is stored when the message states another rule, or more than the stored one", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title, missing: ["one minute"] } });

    expect(await f.reads(OTHER)).toMatchObject({ instructionCandidateCount: 1 });
    expect(await f.reads(AGAIN)).toMatchObject({ instructionCandidateCount: 1 });
    expect(await f.waiting()).toHaveLength(3);
    expect((await f.checks()).map(({ storedRuleCount }) => storedRuleCount)).toEqual([1, 2]);
  });

  /** `AGAIN` also ends a rule of another message, so it is stored although `FIRST` states it. */
  async function alsoEnding(f: Awaited<ReturnType<typeof scene>>): Promise<PlannedRule> {
    await f.reads(OTHER, ANOTHER_MESSAGE);
    const ended = await f.apply();
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title } });
    return { ...AGAIN, operation: "replace", replaces: [generatedRulePath(ended)] };
  }
  const stored = async (f: Awaited<ReturnType<typeof scene>>) =>
    (await f.waiting()).find(({ instruction }) => instruction.title === AGAIN.title);

  it("is stored with a reason when it also ends another rule and the stating rule waits", async () => {
    const f = await scene();
    const replacing = await alsoEnding(f);
    await f.reads(FIRST);

    expect(await f.reads(replacing)).toMatchObject({ instructionCandidateCount: 1 });
    expect((await stored(f))?.reasonIds).toContain("same_words_rule_waiting");
  });

  it("names the stating rule in force as held, unless the owner stated that rule again", async () => {
    for (const statedAgain of [false, true]) {
      const f = await scene();
      const replacing = await alsoEnding(f);
      await f.reads(FIRST);
      const ruleId = await f.apply();
      if (statedAgain)
        await recordRuleSource(f.root, {
          ruleId,
          statement: FIRST.statement,
          exceptions: [],
          // It rests on both messages, so the first still finds it.
          turns: [
            { messageId: MESSAGE, saidAt: new Date().toISOString() },
            {
              messageId: `msg_${"3".repeat(24)}`,
              saidAt: new Date(Date.now() + RETRY_AFTER_MS).toISOString(),
            },
          ].map((message) => ({
            turn: FIRST.statement,
            precedingAgentTurn: null,
            via: "app" as const,
            ...message,
          })),
          quotes: [],
          check: ruleSourceCheck("stated_again", { verdict: "agree", reasonIds: [] }, new Date()),
          now: new Date(),
        });

      expect(await f.reads(replacing)).toMatchObject({ instructionCandidateCount: 1 });
      expect(await f.checks()).toHaveLength(1);
      expect((await stored(f))?.instruction.replaces?.includes(generatedRulePath(ruleId))).toBe(
        !statedAgain,
      );
    }
  });

  it("counts the check against the day's tokens", async () => {
    const f = await scene();
    const spent = async () => (await readInstructionCaptureState(f.root)).budget.tokensToday;
    await f.reads(FIRST);
    const unchecked = await spent();
    await f.reads(OTHER);

    expect(await f.checks()).toHaveLength(1);
    expect((await spent()) - unchecked).toBe(unchecked + CHECK_TOKENS);
  });

  it("is judged against the rules one request cannot show in the next one", async () => {
    const f = await scene();
    // More readings than one hour allows, so they spread over hours.
    const start = Date.now();
    const hourOf = (step: number) =>
      new Date(start + Math.floor(step / MAXIMUM_ASSESSMENTS_PER_HOUR) * HOUR_MS);
    for (let step = 0; step <= MAXIMUM_SAME_WORDS_RULES; step += 1) {
      const rule = { title: `Step ${step}`, statement: `Follow step ${step}.` };
      await f.reads(rule, MESSAGE, hourOf(step));
    }
    const waiting = await f.waiting();
    expect(waiting).toHaveLength(MAXIMUM_SAME_WORDS_RULES + 1);
    const last = waiting.sort((a, b) => a.ruleId.localeCompare(b.ruleId)).at(-1)!;
    await f.sameWords({ [AGAIN.title]: { nearest: last.instruction.title } });

    const now = hourOf(MAXIMUM_SAME_WORDS_RULES);
    expect(await f.reads(AGAIN, MESSAGE, now)).toMatchObject({ coveredCount: 1 });
    expect((await f.checks()).slice(-2).map(({ storedRuleCount }) => storedRuleCount)).toEqual([
      MAXIMUM_SAME_WORDS_RULES,
      1,
    ]);
    // One reading for each stored rule, so a slow host needs more than the usual limit.
  }, 90_000);

  it("is never compared with a rule of another message", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title } });

    expect(await f.reads(AGAIN, ANOTHER_MESSAGE)).toMatchObject({ instructionCandidateCount: 1 });
    expect(await f.checks()).toEqual([]);
  });

  it("waits in the queue while the provider cannot check, and settles once it can", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({ fail: true });

    expect(await f.reads(AGAIN)).toMatchObject({ assessedCount: 0, instructionCandidateCount: 0 });
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    await f.sameWords({ [AGAIN.title]: { nearest: FIRST.title } });
    expect(await f.cycle(new Date(Date.now() + RETRY_AFTER_MS))).toMatchObject({ coveredCount: 1 });
    expect(await f.waiting()).toHaveLength(1);
  });

  it("is stored with a reason when no attempt could finish the check", async () => {
    const contradicting = { nearest: FIRST.title, missing: ["one minute"], alreadyStated: true };
    for (const unanswered of [{ fail: true }, { [AGAIN.title]: contradicting }]) {
      const f = await scene();
      await f.reads(FIRST);
      await f.sameWords(unanswered);
      const start = Date.now();
      await f.reads(AGAIN, MESSAGE, new Date(start));
      for (let attempt = 1; attempt < ATTEMPTS; attempt += 1) {
        expect(await stored(f)).toBeUndefined();
        await f.cycle(new Date(start + attempt * RETRY_AFTER_MS));
      }

      const candidate = (await stored(f))!;
      expect(candidate.reasonIds).toContain("same_words_unchecked");
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
      expect(await f.waiting()).toHaveLength(2);
      expect(await f.checks()).toHaveLength(ATTEMPTS);
      // The rule in force still says that the check never finished.
      await applyDurableInstructionCandidate({
        repositoryRoot: f.root,
        candidateId: candidate.candidateId,
        now: new Date(),
      });
      expect((await readRuleSource(f.root, candidate.ruleId))?.checks).toEqual([
        expect.objectContaining({
          occasion: "registered",
          verdict: "agree",
          reasonIds: expect.arrayContaining(["same_words_unchecked"]),
        }),
      ]);
    }
  });

  it("defers the turn, uncounted, when the provider is at its limit", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({ quota: true });

    expect(await f.reads(AGAIN)).toMatchObject({
      deferred: expect.any(String),
      assessedCount: 0,
      instructionCandidateCount: 0,
    });
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
  });

  it("decides nothing from an answer that contradicts itself", async () => {
    const f = await scene();
    await f.reads(FIRST);
    await f.sameWords({
      [AGAIN.title]: { nearest: FIRST.title, missing: ["one minute"], alreadyStated: true },
    });

    expect(await f.reads(AGAIN)).toMatchObject({ assessedCount: 0, coveredCount: 0 });
    expect(await listQueuedInstructionCaptures(f.root)).toHaveLength(1);
    expect(await f.waiting()).toHaveLength(1);
  });
});

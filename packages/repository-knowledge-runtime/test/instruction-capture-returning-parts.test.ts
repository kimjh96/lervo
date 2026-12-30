// The owner states a rule again whose sentences a later rule had replaced, or which had ended: the
// words bring the whole rule back (ADR-1063), by either way the conversation cycle reads them.
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  citedSectionHash,
  citedSectionText,
  createDurableInstructionPlan,
  type GroundedDurableInstruction,
  knowledgeRuleProfileItemId,
  listDurableInstructionCandidates,
  sha256,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import { applyDurableInstructionByRoute } from "../src/durable-instruction-store-apply.js";
import {
  captureContentWaits,
  changeKnowledgeRule,
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
  readDeliverableKnowledgeRules,
  readKnowledgeStore,
  readStoreInstructionPlanning,
  recordKnowledgeRuleViolation,
  ruleSourceCheck,
  storePlanReaders,
  writeOwnerKnowledgeRule,
} from "../src/index.js";
import {
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  type QueuedInstructionCapture,
} from "../src/instruction-capture-queue.js";
import { readHeldOwnerRules } from "../src/instruction-capture-held-rule.js";
import {
  readRuleSource,
  recordRuleSource,
  RULE_SOURCE_ROOT,
  writeRuleSourceCitations,
} from "../src/instruction-capture-rule-source.js";
import { readInstructionCaptureState } from "../src/instruction-capture-state.js";
import { writeKnowledgeRuleEnding } from "../src/knowledge-rule-review-write.js";
import { readKnowledgeRuleProfile } from "../src/knowledge-rule-changes.js";
import { readRuleProfileVersion } from "../src/knowledge-rule-profile-versions.js";
import {
  type KnowledgeRuleScopeWrite,
  recordKnowledgeRuleScopes,
} from "../src/knowledge-rule-scope-write.js";
import { ruleEndings, rulePartsOver } from "../src/rule-sentences-over.js";
import {
  captureAnswer,
  captureStoreScene,
  digest,
  messageOf,
  storeCaptureFixture,
} from "./instruction-capture-store-fixture.js";

captureStoreScene();

const ASSESSMENT = "instruction_capture_assessment";
const OVER = "Start every hook in the old mode.";
const KEPT = "Keep hooks under one second.";
const HOOKS = { title: "Hooks", statement: `${OVER} ${KEPT}` };
const AGAIN = "Hooks start in the old mode, and stay under one second. I say it again.";
const FIRST_SAID = "2026-11-30T07:00:00.000Z";
const LATER_SENTENCE = "Remove the old mode.";
/** After `FIRST_SAID`, in this order, and long before a test stores anything. */
const BETWEEN = new Date("2026-12-02T07:00:00.000Z");
const LATER_SAID = "2026-12-04T07:00:00.000Z";
const AFTER_LATER = new Date("2026-12-06T07:00:00.000Z");
const laterId = `rule_${"b".repeat(24)}`;
const otherId = `rule_${"c".repeat(24)}`;
const OTHER_SENTENCE = "Keep hooks under two seconds.";
const fillerId = `rule_${"a".repeat(24)}`;
const DATED = "Date each note.";
const FILLER = `Keep each note under a page. ${DATED}`;
/** Long enough for the clock to give the next words a later time. */
const moment = () => new Promise((resolve) => setTimeout(resolve, 5));
const pathOf = (ruleId: string) => `docs/instructions/generated/${ruleId}.md`;
const ruleFile = (ruleId: string, title: string, body: string) =>
  `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${ruleId}\n---\n\n# ${title}\n\n${body}\n`;

type Over = "ended" | "replaced";
type Read = "a statement" | "a statement a rule covers" | "a covered rule";
type Limits = Partial<Pick<GroundedDurableInstruction, "exceptions" | "scope">>;

const unrelated = {
  schemaVersion: 2,
  sharedScope: true,
  olderRemains: [],
  relation: "unrelated",
  citations: [],
};
const contradicts = {
  ...unrelated,
  relation: "contradict",
  citations: [
    { rule: "older", sentence: LATER_SENTENCE },
    { rule: "newer", sentence: OVER },
  ],
};

/** Where the disk holds one stored content. */
async function contentPath(contentHash: string): Promise<string> {
  const state = process.env.LERVO_USER_STATE_DIRECTORY!;
  const name = contentHash.slice("sha256:".length);
  const [stored, ...more] = (await readdir(state, { recursive: true })).filter((path) =>
    path.replaceAll("/", "").endsWith(name),
  );
  expect(more).toEqual([]);
  return resolve(state, stored!);
}

/** Removes one stored content from the disk, as damage does. */
const loseContent = async (contentHash: string) => rm(await contentPath(contentHash));

/** Runs `during` while one stored content cannot be opened, which passes. */
async function whileClosed<T>(contentHash: string, during: () => Promise<T>): Promise<T> {
  const path = await contentPath(contentHash);
  await chmod(path, 0);
  try {
    return await during();
  } finally {
    await chmod(path, 0o600);
  }
}

/** A scope Lervo decided for a rule's current text. */
const derivedScope = ({
  ruleId,
  basedOn,
}: StoredKnowledgeRuleProfile): KnowledgeRuleScopeWrite => ({
  ruleId,
  scope: { paths: [], roles: [], phases: [], actions: ["commit"] },
  documents: [],
  derivation: {
    basedOn,
    outcome: "derived",
    reach: "narrower",
    reasonIds: [],
    grounds: [],
    evidenceRefs: ["sha256:proposal", "sha256:check"],
    by: "lervo",
    decidedAt: FIRST_SAID,
  },
});

/** What the owner said for a rule, kept beside it as capture keeps it. */
const sourceOf = (
  ruleId: string,
  statement: string,
  saidAt: string,
  exceptions: string[] = [],
) => ({
  ruleId,
  statement,
  exceptions,
  turns: [
    {
      turn: statement,
      precedingAgentTurn: null,
      messageId: messageOf(statement),
      saidAt,
      via: "terminal" as const,
    },
  ],
  quotes: [],
  check: ruleSourceCheck("registered", { verdict: "agree", reasonIds: [] }, new Date(saidAt)),
  now: new Date(saidAt),
});

/** A store whose rule `HOOKS` no longer has `OVER`, and a turn that states the rule again. */
async function scene(input: {
  over: Over;
  read?: Read;
  crossCheck?: string;
  limits?: Limits;
  /** When the owner said the later rule; without it this Mac keeps no source of that rule. */
  laterSaidAt?: string;
}) {
  const answers: Record<string, unknown> = {};
  const f = await storeCaptureFixture(answers, {
    [fillerId]: ruleFile(fillerId, "Notes", FILLER),
  });
  const inStore = async <T>(run: (store: KnowledgeStoreStorage) => Promise<T>): Promise<T> => {
    const store = await openKnowledgeStoreStorage(f.root);
    try {
      return await run(store);
    } finally {
      await store.close();
    }
  };
  const statement = captureAnswer({ ...HOOKS, ...input.limits });
  const plan = async (words: "said_now" | "said_before" = "said_now") =>
    createDurableInstructionPlan({
      repositoryRoot: f.root,
      projectId: f.storage.manifest.projectId,
      requestDigest: digest("request"),
      resolverResultDigest: digest("result"),
      instruction: statement.response.durableInstruction,
      ...storePlanReaders(await readStoreInstructionPlanning(f.root), words),
    });
  const first = await plan();
  const ruleId = first.ruleId!;
  const text = (first.operations[0] as { content: string }).content;
  const write = (statementId: string, id: string, body: string, more: object = {}) =>
    inStore((store) =>
      writeOwnerKnowledgeRule(store, {
        statementId,
        ruleId: id,
        text: body,
        supersedes: [],
        ...more,
      }),
    );
  await write("kinstruction_first", ruleId, text);
  await recordRuleSource(
    f.root,
    sourceOf(ruleId, HOOKS.statement, FIRST_SAID, input.limits?.exceptions),
  );
  if (input.laterSaidAt !== undefined)
    await recordRuleSource(f.root, sourceOf(laterId, LATER_SENTENCE, input.laterSaidAt));
  if (input.over === "ended")
    await inStore((store) =>
      writeKnowledgeRuleEnding(store, {
        root: f.root,
        ruleId,
        contentHash: sha256(text),
        now: new Date(),
        decision: {
          kind: "ended_part",
          part: { sentences: [OVER], endsWhen: "the old mode is gone", checkRef: sha256("check") },
        },
      }),
    );
  else
    await write("kinstruction_later", laterId, ruleFile(laterId, "No old mode", LATER_SENTENCE), {
      checkedReplacedParts: [
        {
          ruleId,
          olderContentHash: sha256(text),
          sentences: [OVER],
          checkRef: sha256("check"),
        },
      ],
    });
  const readAs: Record<Read, ReturnType<typeof captureAnswer>> = {
    "a statement": statement,
    "a statement a rule covers": captureAnswer({ ...HOOKS, ...input.limits, conflict: "covered" }),
    "a covered rule": captureAnswer(
      { ...HOOKS, title: "The hooks", conflict: "covered" },
      pathOf(ruleId),
    ),
  };
  const answer = readAs[input.read ?? "a statement"];
  answers[digest(AGAIN)] = { ...answer, crossCheck: input.crossCheck ?? "agree" };
  answers[digest(HOOKS.statement)] = answer;
  await f.plan(answers);
  await f.conflictAnswer(unrelated);
  const planning = async () => (await readStoreInstructionPlanning(f.root))!;
  return {
    ...f,
    ruleId,
    inStore,
    planning,
    planNow: plan,
    partsOver: () => inStore((store) => rulePartsOver(store, ruleId)),
    /** Another later rule takes the place of `sentence`, said when the test runs. */
    replaceToo: (sentence: string) =>
      write("kinstruction_other", otherId, ruleFile(otherId, "Hook time", OTHER_SENTENCE), {
        checkedReplacedParts: [
          {
            ruleId,
            olderContentHash: sha256(text),
            sentences: [sentence],
            checkRef: sha256("other check"),
          },
        ],
      }),
    note: async () => (await planning()).partsNote(pathOf(ruleId)),
    retireLater: (reason: "ended" | "owner_said") =>
      inStore((store) =>
        changeKnowledgeRule(store, {
          ruleId: laterId,
          request: {
            kind: "state",
            toState: "retired",
            reason,
            by: reason === "ended" ? "lervo" : "owner",
            evidenceRefs: reason === "ended" ? [sha256("evidence")] : [],
          },
        }),
      ),
    /** Ends the rule itself: its work was done, or the later rule took its place. */
    endWhole: (how: "retired" | "superseded") =>
      inStore((store) =>
        changeKnowledgeRule(store, {
          ruleId,
          request: {
            kind: "state",
            ...(how === "retired"
              ? { toState: "retired", reason: "ended" }
              : { toState: "superseded", reason: "conflict_check", supersededBy: laterId }),
            by: "lervo",
            evidenceRefs: [sha256("evidence")],
          },
        }),
      ),
    /** The owner ends a rule that another had already replaced. */
    retireReplaced: () =>
      inStore((store) =>
        changeKnowledgeRule(store, {
          ruleId,
          request: {
            kind: "state",
            toState: "retired",
            reason: "owner_said",
            by: "owner",
            evidenceRefs: [],
          },
        }),
      ),
    inForce: async () => !(await planning()).inactiveRuleIds.has(ruleId),
    judged: async () =>
      (await f.calls()).filter((call) => call.task === "owner_rule_conflict_check").length,
    async apply() {
      const [candidate] = await listDurableInstructionCandidates(f.root);
      return inStore((store) =>
        applyDurableInstructionByRoute({
          storage: store,
          repositoryRoot: f.root,
          candidate: candidate!,
          now: new Date(),
        }),
      );
    },
  };
}

describe("a conversation turn that states a rule with sentences that are over", () => {
  const reads: Read[] = ["a statement", "a statement a rule covers", "a covered rule"];
  it.each(reads.flatMap((read) => (["ended", "replaced"] as const).map((over) => [over, read])))(
    "brings the %s sentences back when it is read as %s",
    async (over, read) => {
      const f = await scene({ over: over as Over, read: read as Read });
      expect(await f.note()).toContain(OVER);

      expect(await f.capture({ turn: AGAIN })).toMatchObject({
        instructionCandidateCount: 1,
        deferred: null,
      });

      expect(await f.apply()).toMatchObject({ status: "applied" });
      expect(await f.note()).toBe("");
      expect((await f.planning()).partsOver(pathOf(f.ruleId))).toBeNull();
      // The rule that had replaced the sentence is judged with the words; an ended one has none.
      expect(await f.judged()).toBe(over === "replaced" ? 1 : 0);
      await expect((await f.planning()).readTarget(pathOf(laterId))).resolves.toEqual(
        over === "replaced" ? expect.stringContaining(LATER_SENTENCE) : null,
      );
    },
  );

  it("brings a covered rule back with its own exceptions and paths", async () => {
    const limits: Limits = {
      exceptions: ["A hook that is being measured may take longer."],
      scope: { kind: "paths", paths: ["README.md"] },
    };
    const f = await scene({ over: "ended", read: "a covered rule", limits });
    const whole = await f.planning().then((store) => store.readRule(pathOf(f.ruleId)));

    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });

    expect(await f.apply()).toMatchObject({ status: "applied" });
    expect(await f.note()).toBe("");
    await expect((await f.planning()).readRule(pathOf(f.ruleId))).resolves.toBe(whole);
  });

  it("ends the later rule the words contradict", async () => {
    const f = await scene({ over: "replaced" });
    await f.conflictAnswer(contradicts);

    await f.capture({ turn: AGAIN });

    expect(await f.apply()).toMatchObject({ status: "applied" });
    expect(await f.note()).toBe("");
    expect((await f.planning()).inactiveRuleIds.has(laterId)).toBe(true);
  });

  it("brings back what a later rule replaced before its own task was done", async () => {
    const f = await scene({ over: "replaced" });
    await f.retireLater("ended");
    expect(await f.note()).toContain(OVER);

    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });

    expect(await f.apply()).toMatchObject({ status: "applied" });
    expect(await f.note()).toBe("");
    expect(await f.judged()).toBe(0);
  });

  it.each(reads)("has nothing to bring back by %s once the later rule is gone", async (read) => {
    const f = await scene({ over: "replaced", read });
    await f.retireLater("owner_said");
    expect(await f.note()).toBe("");

    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 0 });
    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    const { assessed } = await readInstructionCaptureState(f.root);
    expect(assessed.at(-1)?.coveredUnknown).toBeUndefined();
  });

  it.each(reads)("brings nothing back when the check disagrees with %s", async (read) => {
    const f = await scene({ over: "ended", read, crossCheck: "disagree" });

    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 0 });

    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await f.note()).toContain(OVER);
  });

  it("says why sentences stay over when the rule's text no longer gives its ID", async () => {
    const f = await scene({ over: "ended" });
    await f.inStore((store) =>
      writeKnowledgeRuleEnding(store, {
        root: f.root,
        ruleId: fillerId,
        contentHash: sha256(ruleFile(fillerId, "Notes", FILLER)),
        now: new Date(),
        decision: {
          kind: "ended_part",
          part: { sentences: [DATED], endsWhen: "the notes are gone", checkRef: sha256("check") },
        },
      }),
    );
    await f.plan({
      [digest(AGAIN)]: {
        ...captureAnswer(
          { title: "Notes", statement: FILLER, conflict: "covered" },
          pathOf(fillerId),
        ),
        crossCheck: "agree",
      },
    });

    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 0 });

    const { assessed } = await readInstructionCaptureState(f.root);
    expect(assessed.at(-1)?.coveredUnknown).toBe("covered_rule_parts_over");
    expect((await f.planning()).partsNote(pathOf(fillerId))).toContain(DATED);
    // The words are kept beside the rule they name, with their time.
    expect(await readRuleSource(f.root, fillerId)).toMatchObject({
      messages: [{ messageId: messageOf(AGAIN) }],
    });
  });

  it.each(reads)("stores nothing for the very words the rule came from, as %s", async (read) => {
    const f = await scene({ over: "ended", read });

    await f.capture({ turn: HOOKS.statement, at: new Date(FIRST_SAID) });

    expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    expect(await f.note()).toContain(OVER);
    expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
  });

  it.each(
    reads.flatMap((read) =>
      [unrelated, contradicts].map((verdict) => ({ read, verdict, relation: verdict.relation })),
    ),
  )(
    "keeps a rule said later when older words are read after it, as $read, judged $relation",
    async ({ read, verdict }) => {
      const f = await scene({ over: "replaced", read, laterSaidAt: LATER_SAID });
      await f.conflictAnswer(verdict);

      expect(await f.capture({ turn: AGAIN, at: BETWEEN })).toMatchObject({
        instructionCandidateCount: 0,
      });

      expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
      expect(await f.note()).toContain(OVER);
      expect((await f.planning()).inactiveRuleIds.has(laterId)).toBe(false);
      const { assessed } = await readInstructionCaptureState(f.root);
      expect(assessed.at(-1)?.coveredUnknown).toBe("covered_rule_parts_over");
      // The words still say when the owner last stated the rule.
      expect((await readRuleSource(f.root, f.ruleId))?.messages.at(-1)).toMatchObject({
        saidAt: BETWEEN.toISOString(),
      });
    },
  );

  it.each(reads)("brings back by %s what words said since the later rule state", async (read) => {
    // The store recorded the later rule only now; its owner's words are what counts.
    const f = await scene({ over: "replaced", read, laterSaidAt: LATER_SAID });

    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: 1,
    });

    expect(await f.apply()).toMatchObject({ status: "applied" });
    expect(await f.note()).toBe("");
  });

  it.each(reads)("brings nothing back by %s for words as old as the later rule", async (read) => {
    const f = await scene({ over: "replaced", read, laterSaidAt: LATER_SAID });

    expect(await f.capture({ turn: AGAIN, at: new Date(LATER_SAID) })).toMatchObject({
      instructionCandidateCount: 0,
    });

    expect(await f.note()).toContain(OVER);
  });

  it.each(["ended", "replaced"] as const)(
    "leaves %s sentences over when only the store tells that the words are older",
    async (over) => {
      const f = await scene({ over });

      expect(await f.capture({ turn: AGAIN, at: BETWEEN })).toMatchObject({
        instructionCandidateCount: 0,
      });

      expect(await f.note()).toContain(OVER);
    },
  );

  it("stops a waiting candidate when more of its rule is replaced since its words", async () => {
    const f = await scene({ over: "ended" });
    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });
    await f.replaceToo(KEPT);

    expect(await f.apply()).toMatchObject({
      status: "stopped",
      stop: { reasonId: "sentences_over_since", laterRules: [] },
    });

    expect(await f.note()).toContain(OVER);
    expect(await f.note()).toContain(KEPT);
  });

  it("dates each part by the version that recorded it, whatever is written since", async () => {
    const f = await scene({ over: "ended" });
    const [ended] = await f.partsOver();
    await f.replaceToo(KEPT);

    const parts = await f.partsOver();

    expect(parts).toHaveLength(2);
    expect(parts).toContainEqual(ended);
    const other = parts.find(({ by }) => by === otherId);
    expect(other!.recordedAt! > ended!.recordedAt!).toBe(true);
  });

  it("leaves sentences over when a version that tells since when cannot be read", async () => {
    const f = await scene({ over: "ended" });
    const ended = await f.inStore(async (store) =>
      readKnowledgeStore(store).items.get(knowledgeRuleProfileItemId(f.ruleId)),
    );
    await f.replaceToo(KEPT);
    await loseContent(ended!.contentHash);
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);

    expect(await f.partsOver()).toContainEqual({ by: null, recordedAt: null });

    expect(warning).toHaveBeenCalledWith(expect.stringMatching(`could not read .*${f.ruleId}`), {
      type: "LervoKnowledgeWarning",
      code: "knowledge_rule_profile_unread",
    });
    warning.mockRestore();
    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 0 });
    expect(await f.note()).toContain(OVER);
  });

  it("names its plan by the change that ended the sentences", async () => {
    const f = await scene({ over: "ended" });
    const now = await f.planNow();
    const before = await f.planNow("said_before");

    expect(now.status).toBe("ready");
    expect(before.status).toBe("current");
    expect((await f.planning()).partsOver(pathOf(f.ruleId))).toMatch(/^parts@\d+$/u);
    expect(await f.planning().then((store) => store.readTargetState(pathOf(f.ruleId)))).toBeNull();
    await f.capture({ turn: AGAIN });
    await f.apply();
    // The same words on the whole rule are current, so they are no retry of the statement above.
    expect((await f.planNow()).status).toBe("current");
    expect((await f.planNow()).planId).not.toBe(now.planId);
  });
});

describe("a conversation turn that states a rule that ended as a whole", () => {
  const reads: Read[] = ["a statement", "a statement a rule covers"];
  const endings = ["retired", "superseded"] as const;

  it.each(endings.flatMap((how) => reads.map((read) => [how, read] as const)))(
    "leaves a %s rule ended for older words read late as %s, and says so",
    async (how, read) => {
      const f = await scene({ over: "replaced", read, laterSaidAt: LATER_SAID });
      await f.endWhole(how);

      expect(await f.capture({ turn: AGAIN, at: BETWEEN })).toMatchObject({
        instructionCandidateCount: 0,
      });

      expect(await f.inForce()).toBe(false);
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
      const { assessed } = await readInstructionCaptureState(f.root);
      expect(assessed).toMatchObject([{ coveredUnknown: "covered_rule_not_in_force" }]);
    },
  );

  it.each(endings.flatMap((how) => reads.map((read) => [how, read] as const)))(
    "puts a %s rule in force again for words said since, read as %s",
    async (how, read) => {
      const f = await scene({ over: "replaced", read, laterSaidAt: LATER_SAID });
      await f.endWhole(how);

      expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });

      expect(await f.apply()).toMatchObject({ status: "applied" });
      expect(await f.inForce()).toBe(true);
    },
  );

  it.each([
    ["the owner's words for the rule that took its place", LATER_SAID, 1],
    ["the time the store recorded it, without those words", undefined, 0],
  ] as const)("counts a replaced rule as ended since %s", async (_since, laterSaidAt, stored) => {
    const f = await scene({
      over: "replaced",
      ...(laterSaidAt === undefined ? {} : { laterSaidAt }),
    });
    await f.endWhole("superseded");

    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: stored,
    });
  });

  it("asks for words later than each ending of a rule taken back once it was replaced", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
    await f.endWhole("superseded");
    await f.retireReplaced();

    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: 0,
    });
  });

  it("asks for words later than the last ending, not only than the rule that replaced it", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
    await f.endWhole("superseded");
    await f.retireReplaced();

    // Said after the later rule, and before the owner ended the replaced one for good.
    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: 0,
    });
  });

  it("leaves a rule ended for words said at the very time it ended", async () => {
    const f = await scene({ over: "ended" });
    await f.endWhole("retired");
    const [ending] = await f.inStore((store) => ruleEndings(store, f.ruleId));

    expect(await f.capture({ turn: AGAIN, at: new Date(ending!.recordedAt!) })).toMatchObject({
      instructionCandidateCount: 0,
    });
    expect(await f.inForce()).toBe(false);
  });

  /** The rule rests: nothing used it. */
  const rest = (f: Awaited<ReturnType<typeof scene>>) =>
    f.inStore((store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: [sha256("evidence")],
        },
      }),
    );
  /** The owner ends the rule, or takes the end back. */
  const ownerChanges = (
    f: Awaited<ReturnType<typeof scene>>,
    change:
      { toState: "retired"; reason: "owner_said" } | { toState: "active"; reason: "restored" },
  ) =>
    f.inStore((store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: { kind: "state", ...change, by: "owner", evidenceRefs: [] },
      }),
    );
  const laterInForce = async (f: Awaited<ReturnType<typeof scene>>) =>
    !(await f.planning()).inactiveRuleIds.has(laterId);

  it.each([unrelated, contradicts])(
    "wakes a dormant rule for older words, without the sentences a later rule took ($relation)",
    async (verdict) => {
      const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
      await rest(f);
      await f.conflictAnswer(verdict);
      expect(await f.inForce()).toBe(false);

      expect(await f.capture({ turn: AGAIN, at: BETWEEN })).toMatchObject({
        instructionCandidateCount: 0,
      });

      expect(await f.inForce()).toBe(true);
      expect(await f.note()).toContain(OVER);
      expect(await laterInForce(f)).toBe(true);
      expect(await f.judged()).toBe(0);
      const { assessed } = await readInstructionCaptureState(f.root);
      expect(assessed.at(-1)?.coveredUnknown).toBe("covered_rule_parts_over");
    },
  );

  it("brings a dormant rule back whole by words said after the later rule", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
    await rest(f);

    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: 1,
    });

    expect(await f.apply()).toMatchObject({ status: "applied" });
    expect(await f.inForce()).toBe(true);
    expect(await f.note()).toBe("");
  });

  it("leaves a dormant rule at rest when the check disagrees with the older words", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID, crossCheck: "disagree" });
    await rest(f);

    await f.capture({ turn: AGAIN, at: BETWEEN });

    expect(await f.inForce()).toBe(false);
  });

  it("keeps a replaced rule the owner then ended over, once the later rule is said again", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
    await f.endWhole("superseded");
    await ownerChanges(f, { toState: "retired", reason: "owner_said" });
    const [retired, replaced] = await f.inStore((store) => ruleEndings(store, f.ruleId));
    expect(retired?.by).toBeNull();
    expect(replaced?.by).toBe(laterId);
    const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms);
    const between = after(retired!.recordedAt!, 1);
    // Said after the owner ended the rule, and before the owner said the later one again.
    await recordRuleSource(
      f.root,
      sourceOf(laterId, `${LATER_SENTENCE} Again.`, after(retired!.recordedAt!, 2).toISOString()),
    );

    expect(await f.capture({ turn: AGAIN, at: between })).toMatchObject({
      instructionCandidateCount: 0,
    });
    expect(await f.inForce()).toBe(false);
  });

  /** The states of the rule's profile versions, newest first, each with its content. */
  const versionsOf = (f: Awaited<ReturnType<typeof scene>>) =>
    f.inStore((store) =>
      Promise.all(
        (readKnowledgeStore(store).history.get(knowledgeRuleProfileItemId(f.ruleId)) ?? [])
          .toReversed()
          .map(async ({ contentHash }) => ({
            contentHash: contentHash!,
            state: (await readRuleProfileVersion(store, contentHash!)).profile!.state,
          })),
      ),
    );

  it("keeps an ended rule over for words said before it ended, though that version does not read", async () => {
    const f = await scene({ over: "ended" });
    await moment();
    const between = new Date();
    await moment();
    await f.endWhole("retired");
    const [ended] = await versionsOf(f);
    await loseContent(ended!.contentHash);

    expect(await f.capture({ turn: AGAIN, at: between })).toMatchObject({
      instructionCandidateCount: 0,
    });
    expect(await f.inForce()).toBe(false);
  });

  describe.each([
    ["replaced", ["superseded", "active"]],
    ["replaced and then retired", ["retired", "superseded", "active"]],
  ] as const)("that was %s, with one version that does not read", (_how, states) => {
    /** The rule out of force, and its newest version of the state `lost` gone from the disk. */
    const damaged = async (lost: string) => {
      const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
      await f.endWhole("superseded");
      if (states.length > 2) await f.retireReplaced();
      const versions = await versionsOf(f);
      expect([...new Set(versions.map(({ state }) => state))]).toEqual(states);
      await loseContent(versions.find(({ state }) => state === lost)!.contentHash);
      await moment();
      return f;
    };
    /** The owner says a rule now, so its words are later than every word before. */
    const sayNow = async (f: Awaited<ReturnType<typeof scene>>, ruleId: string, words: string) => {
      await moment();
      await recordRuleSource(f.root, sourceOf(ruleId, words, new Date().toISOString()));
      await moment();
    };

    it.each(states)("keeps it over for words older than the later rule's: %s", async (lost) => {
      const f = await damaged(lost);
      const between = new Date();
      await sayNow(f, laterId, `${LATER_SENTENCE} Again.`);

      await f.capture({ turn: AGAIN, at: between });

      expect(await f.inForce()).toBe(false);
      expect(await listDurableInstructionCandidates(f.root)).toEqual([]);
    });

    it.each(states)("puts it in force for words said after every rule: %s", async (lost) => {
      const f = await damaged(lost);

      expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });
      expect(await f.apply()).toMatchObject({ status: "applied" });

      expect(await f.inForce()).toBe(true);
    });

    it.each(states)("does not count a rule stored since as its end: %s", async (lost) => {
      const f = await damaged(lost);
      const between = new Date();
      await sayNow(f, otherId, OTHER_SENTENCE);
      await f.inStore((store) =>
        writeOwnerKnowledgeRule(store, {
          statementId: "kinstruction_other",
          ruleId: otherId,
          text: ruleFile(otherId, "Slower hooks", OTHER_SENTENCE),
          supersedes: [],
        }),
      );

      expect(await f.capture({ turn: AGAIN, at: between })).toMatchObject({
        instructionCandidateCount: 1,
      });
    });
  });

  describe("whose newest record cannot be opened for a moment", () => {
    /** The rule with a scope and a weight Lervo gave it, and what its profile holds now. */
    async function placed() {
      const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
      const profile = () =>
        f.inStore((store) => readKnowledgeRuleProfile(store, readKnowledgeStore(store), f.ruleId));
      await f.inStore(async (store) => {
        await recordKnowledgeRuleScopes(store, [derivedScope(await profile())], new Date());
        const evidenceRefs = ["chk_1", "chk_2", "chk_3"].map((evidenceRef) =>
          recordKnowledgeRuleViolation(
            store,
            { ruleId: f.ruleId, source: "check_failed", evidenceRef },
            new Date(),
          ),
        );
        await changeKnowledgeRule(store, {
          ruleId: f.ruleId,
          request: {
            kind: "weight",
            toWeight: "required",
            reason: "violations",
            by: "lervo",
            evidenceRefs,
          },
        });
      });
      const newest = async () => (await versionsOf(f))[0]!.contentHash;
      return { ...f, profile, newest };
    }

    it("keeps the candidate, and applies it later with the rule's scope and weight", async () => {
      const f = await placed();
      const before = await f.profile();
      expect(before).toMatchObject({ weight: "required", scope: { actions: ["commit"] } });
      expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });

      const applied = whileClosed(await f.newest(), f.apply);
      await expect(applied).rejects.toMatchObject({ code: "EACCES" });
      expect(await listDurableInstructionCandidates(f.root)).toHaveLength(1);
      expect(await f.profile()).toEqual(before);

      expect(await f.apply()).toMatchObject({ status: "applied" });
      const { weight, scope, scopeDerivation, replacedParts } = await f.profile();
      expect({ weight, scope, scopeDerivation }).toEqual({
        weight: before.weight,
        scope: before.scope,
        scopeDerivation: before.scopeDerivation,
      });
      expect(replacedParts).toBeUndefined();
    });

    const MINUTE = 60_000;
    const CLOSED_CYCLES = 5;
    /** Later than any wait a cycle at `at` can have set. */
    const nextHour = (at: Date) => new Date(at.getTime() + 61 * MINUTE);
    const assessments = async (f: { calls: () => Promise<Array<Record<string, unknown>>> }) =>
      (await f.calls()).filter(({ task }) => task === ASSESSMENT).length;

    const everyRead: Read[] = [...reads, "a covered rule"];
    const whole = endings.flatMap((over) =>
      everyRead.map((read) => ({ over, read, ending: `a ${over} rule` })),
    );
    const parts = everyRead.map((read) => ({
      over: "parts" as const,
      read,
      ending: "some sentences",
    }));
    it.each([...whole, ...parts])(
      "keeps the words of $read through many closed cycles, and brings back $ending",
      async ({ over, read }) => {
        const f = await scene({ over: "ended", read });
        if (over !== "parts") await f.endWhole(over);
        const closed = (await versionsOf(f))[0]!.contentHash;
        let at = new Date();
        const waits: QueuedInstructionCapture[] = [];
        await whileClosed(closed, async () => {
          await f.capture({ turn: AGAIN });
          for (let cycle = 1; cycle < CLOSED_CYCLES; cycle += 1) {
            at = nextHour(at);
            expect(await f.cycle(at)).toMatchObject({ assessedCount: 0, deferred: null });
            waits.push(...(await listQueuedInstructionCaptures(f.root)));
          }
        });

        expect(waits.map(({ attempts }) => attempts)).toEqual([0, 0, 0, 0]);
        expect(waits.at(-1)?.contentWait).toMatchObject({ cause: "EACCES", tries: CLOSED_CYCLES });
        expect(captureContentWaits([waits.at(-1)!])).toMatchObject({
          queuedCount: 1,
          causes: ["EACCES"],
          since: waits[0]!.contentWait!.since,
        });
        expect(Date.parse(waits.at(-1)!.expiresAt)).toBeGreaterThan(
          at.getTime() + 24 * 60 * MINUTE,
        );
        // The assessment made first is kept, so no closed cycle asks for another.
        expect(await assessments(f)).toBe(1);
        expect(await listDurableInstructionCandidates(f.root)).toEqual([]);

        // The words the reading called covered are read again, now that the rule is known to be over.
        await f.plan({
          [digest(AGAIN)]: captureAnswer(HOOKS),
          [digest(HOOKS.statement)]: captureAnswer(HOOKS),
        });
        for (let cycle = 0; cycle < 2; cycle += 1) await f.cycle((at = nextHour(at)));
        expect(await listDurableInstructionCandidates(f.root)).toHaveLength(1);
        expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
        expect(await assessments(f)).toBe(over !== "parts" && read === "a covered rule" ? 2 : 1);
      },
    );

    /** The words a reading calls covered by a rule that is over, and the record of that rule. */
    async function coveredByAnEndedRule() {
      const f = await scene({ over: "ended", read: "a covered rule" });
      await f.endWhole("retired");
      return { ...f, closed: (await versionsOf(f))[0]!.contentHash };
    }
    /** What the words come to once the reading sees that no rule in force covers them. */
    async function readAgain(f: Awaited<ReturnType<typeof scene>>, at = new Date()) {
      await f.plan({
        [digest(AGAIN)]: captureAnswer(HOOKS),
        [digest(HOOKS.statement)]: captureAnswer(HOOKS),
      });
      await f.cycle(nextHour(at));
      expect(await listQueuedInstructionCaptures(f.root)).toEqual([]);
      return listDurableInstructionCandidates(f.root);
    }

    it("reads covered words again when the record opens while the model reads them", async () => {
      const f = await coveredByAnEndedRule();
      await f.insideCall(ASSESSMENT, `chmod 600 "${await contentPath(f.closed)}"`);

      await whileClosed(f.closed, () => f.capture({ turn: AGAIN }));

      expect(await listQueuedInstructionCaptures(f.root)).toMatchObject([{ attempts: 0 }]);
      expect(await readAgain(f)).toHaveLength(1);
    });

    it("reads covered words again when the cycle ended before it wrote that they wait", async () => {
      const f = await coveredByAnEndedRule();
      await whileClosed(f.closed, () => f.capture({ turn: AGAIN }));
      const [waiting] = await listQueuedInstructionCaptures(f.root);
      const { contentWait, nextAttemptAt, ...asQueued } = waiting!;
      expect([contentWait, nextAttemptAt]).not.toContain(undefined);
      const file = resolve(f.root, INSTRUCTION_CAPTURE_QUEUE_ROOT, `${waiting!.captureId}.json`);
      await writeFile(file, JSON.stringify(asQueued));

      await f.cycle();
      expect(await readAgain(f)).toHaveLength(1);
    });

    /** The rule cites a section that no longer says what the rule agreed with, and shows it. */
    async function citing() {
      const f = await placed();
      const cited = { path: "docs/hooks.md", heading: "Modes" };
      const document = (body: string) => `# Hooks\n\n## ${cited.heading}\n\n${body}\n`;
      const agreed = "The old mode.";
      const write = (body: string) => writeFile(resolve(f.root, cited.path), document(body));
      const text = citedSectionText(document(agreed), cited.heading)!;
      const citedSections = [{ ...cited, contentHash: citedSectionHash(text) }];
      await mkdir(resolve(f.root, "docs"), { recursive: true });
      await write("The new mode.");
      await recordRuleSource(f.root, {
        ...sourceOf(f.ruleId, HOOKS.statement, FIRST_SAID),
        citedSections,
      });
      const source = async () => (await readRuleSource(f.root, f.ruleId))!;
      const diverged = { contentHash: null, at: FIRST_SAID, reasonIds: ["cited_section_missing"] };
      const marked = citedSections.map((section) => ({ ...section, diverged }));
      await writeRuleSourceCitations(f.root, await source(), marked);
      const spent = async () => {
        const { assessed, budget } = await readInstructionCaptureState(f.root);
        return { settled: assessed.length, calls: budget.assessmentsToday };
      };
      return { ...f, source, marked, spent, sayAgreed: () => write(agreed) };
    }

    it("goes on past a closed rule that cites a changed section, and judges it once it opens", async () => {
      const f = await citing();
      const others = ["Date every note you keep.", "Sign every note you keep."];
      const read = (statement: string) => captureAnswer({ title: statement, statement });
      await f.plan(Object.fromEntries(others.map((other) => [digest(other), read(other)])));

      await whileClosed(await f.newest(), async () => {
        for (const [before, turn] of others.entries()) {
          expect(await f.capture({ turn })).toMatchObject({ status: "completed", deferred: null });
          expect(await f.spent()).toEqual({ settled: before + 1, calls: before + 1 });
        }
        // Delivery names the closed rule, which is what attention shows.
        const { unreadable } = await f.inStore((store) =>
          readDeliverableKnowledgeRules(store, f.root),
        );
        expect(JSON.stringify(unreadable)).toContain(f.ruleId);
      });
      expect((await f.source()).citedSections).toEqual(f.marked);

      await f.cycle();
      expect((await f.source()).citedSections).not.toEqual(f.marked);
    });

    it("keeps what the turns spent and settled when the review after them fails", async () => {
      const f = await citing();
      await f.plan({ [digest(HOOKS.statement)]: captureAnswer(HOOKS) });
      await f.sayAgreed();
      const sources = resolve(f.root, RULE_SOURCE_ROOT);
      await chmod(sources, 0o500);
      try {
        const cycle = f.capture({ turn: HOOKS.statement });
        await expect(cycle).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        await chmod(sources, 0o700);
      }
      expect(await f.spent()).toEqual({ settled: 1, calls: 1 });
    });

    it("settles the other turns, and tries the waiting one only when its time comes", async () => {
      const f = await placed();
      await f.endWhole("superseded");
      const other = "Date every note you keep.";
      await f.plan({
        [digest(AGAIN)]: captureAnswer(HOOKS),
        [digest(other)]: captureAnswer({ title: "Dated notes", statement: other }),
      });

      await whileClosed(await f.newest(), async () => {
        await enqueueInstructionCapture({
          repositoryRoot: f.root,
          source: "terminal_prompt",
          provider: "claude",
          ownerTurn: AGAIN,
          precedingAgentTurn: null,
          messageId: messageOf(AGAIN),
          saidAt: AFTER_LATER,
          now: new Date(),
        });
        // One cycle reads both, the turn that waits first.
        expect(await f.capture({ turn: other })).toMatchObject({ instructionCandidateCount: 1 });
        const waiting = await listQueuedInstructionCaptures(f.root);
        expect(waiting).toMatchObject([
          { ownerTurn: AGAIN, attempts: 0, contentWait: { tries: 1 } },
        ]);

        await f.cycle();
        expect(await listQueuedInstructionCaptures(f.root)).toEqual(waiting);
      });
    });

    it("counts a failed attempt as one again once the record opens", async () => {
      const f = await placed();
      await f.endWhole("superseded");
      await whileClosed(await f.newest(), () => f.capture({ turn: AGAIN }));
      await f.plan({ [digest(AGAIN)]: { ...captureAnswer(HOOKS), crossCheck: "fail" } });

      await f.cycle(nextHour(new Date()));

      const [turn] = await listQueuedInstructionCaptures(f.root);
      expect(turn).toMatchObject({ attempts: 1 });
      expect(turn).not.toHaveProperty("contentWait");
    });
  });

  it("asks for words later than the last of two endings with a time in force between", async () => {
    const f = await scene({ over: "ended" });
    await f.endWhole("retired");
    await ownerChanges(f, { toState: "active", reason: "restored" });
    await ownerChanges(f, { toState: "retired", reason: "owner_said" });
    const endings = await f.inStore((store) => ruleEndings(store, f.ruleId));
    expect(endings).toHaveLength(1);

    expect(
      await f.capture({
        turn: AGAIN,
        at: new Date(Date.parse(endings[0]!.recordedAt!) - 1),
      }),
    ).toMatchObject({ instructionCandidateCount: 0 });
    expect(await f.inForce()).toBe(false);
  });

  it("does not count an ending that was taken back before the last one", async () => {
    const f = await scene({ over: "replaced", laterSaidAt: LATER_SAID });
    await f.endWhole("retired");
    await f.inStore((store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: {
          kind: "state",
          toState: "active",
          reason: "restored",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    );
    expect(await f.inForce()).toBe(true);
    await f.endWhole("superseded");

    // Said after the later rule, and before the store recorded the first ending.
    expect(await f.capture({ turn: AGAIN, at: AFTER_LATER })).toMatchObject({
      instructionCandidateCount: 1,
    });
  });

  it("dates an ending by the version that recorded it, whatever is written since", async () => {
    const f = await scene({ over: "ended" });
    await f.endWhole("retired");
    const ended = await f.inStore((store) => ruleEndings(store, f.ruleId));
    await f.inStore((store) =>
      changeKnowledgeRule(store, {
        ruleId: f.ruleId,
        request: {
          kind: "weight",
          toWeight: "reference",
          reason: "stated",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    );

    expect(ended).toEqual([{ by: null, recordedAt: expect.any(String) as string }]);
    expect(await f.inStore((store) => ruleEndings(store, f.ruleId))).toEqual(ended);
  });

  it.each([
    ["leaves it ended for earlier words", AFTER_LATER, 0],
    ["takes words said from now on", undefined, 1],
  ] as const)("%s when the rule's record cannot be read", async (_what, at, stored) => {
    const f = await scene({ over: "ended" });
    await f.endWhole("retired");
    await loseContent(
      await f.inStore(
        async (store) =>
          readKnowledgeStore(store).items.get(knowledgeRuleProfileItemId(f.ruleId))!.contentHash,
      ),
    );

    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);

    const captured = await f.capture({ turn: AGAIN, ...(at === undefined ? {} : { at }) });

    expect(captured).toMatchObject({ instructionCandidateCount: stored });
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(`could not read .*${f.ruleId}`), {
      type: "LervoKnowledgeWarning",
      code: "knowledge_rule_profile_unread",
    });
    warning.mockRestore();
  });

  it("holds the rule an agent submitted from words said before the end", async () => {
    const f = await scene({ over: "ended" });
    await f.endWhole("retired");
    await enqueueInstructionCapture({
      repositoryRoot: f.root,
      source: "terminal_prompt",
      provider: "claude",
      ownerTurn: AGAIN,
      precedingAgentTurn: null,
      retained: true,
      ownerVerified: true,
      proposedRule: HOOKS,
      messageId: messageOf(AGAIN),
      saidAt: BETWEEN,
      now: new Date(),
    });

    await f.cycle();

    expect(await f.inForce()).toBe(false);
    expect(await readHeldOwnerRules(f.root)).toMatchObject([
      { reasonIds: ["restates_inactive_rule"] },
    ]);
  });

  it("stops a waiting candidate when its rule ends after its words", async () => {
    const f = await scene({ over: "ended" });
    expect(await f.capture({ turn: AGAIN })).toMatchObject({ instructionCandidateCount: 1 });
    await f.endWhole("retired");

    expect(await f.apply()).toMatchObject({
      status: "stopped",
      stop: { reasonId: "restates_inactive_rule", laterRules: [] },
    });

    expect(await f.inForce()).toBe(false);
  });
});

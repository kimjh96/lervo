// ADR-0979: intake sees the rules already stored from the message it quotes, on both routes.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  listQueuedInstructionCaptures,
  readHeldCaptures,
  readStoreInstructionPlanning,
  recordOwnerTurn,
  writeOwnerKnowledgeRule,
  type KnowledgeRuleScopeAsk,
} from "@lervo/repository-knowledge-runtime";
import { listDurableInstructionCandidates, sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import { formatIntake } from "../src/durable-instruction-intake-format.js";
import {
  committedRepository,
  correctionScene,
  instruction,
  intake,
  DAY_MS,
  LONG_AGO,
  messageIdAt,
  OTHER_WORDS,
  pathOf,
  storedRule,
  storeRepository,
} from "./owner-rule-correction-fixture.js";

const execute = promisify(execFile);
const WORDS = "Stop a screen test after one minute.";
const YESTERDAY = new Date(Date.now() - DAY_MS);
const FIRST = instruction("Limit screen tests", WORDS);
const AGAIN = instruction("One minute a test", "A screen test may run for one minute.");
const SAME_WORDS = "owner_rule_same_words_check";
const CONFLICT = "owner_rule_conflict_check";

type Request = { task?: string; storedRules?: { title: string; reference: string }[] };

/** Answers each task with what the test gives; any other check of a rule is unavailable. */
function model(answers: Record<string, (request: Request) => unknown>) {
  const asked: string[] = [];
  const ask: KnowledgeRuleScopeAsk = async ({ request }) => {
    const { task = "" } = request as Request;
    asked.push(task);
    const answer = answers[task]?.(request as Request);
    return answer === undefined ? { status: "failed" } : { status: "answered", value: answer };
  };
  return { ask, asked: (task: string) => asked.filter((name) => name === task).length };
}
const statedBy = (title: string) => (request: Request) => {
  const nearest = request.storedRules!.find((rule) => rule.title === title)?.reference ?? null;
  return { schemaVersion: 1, nearest, missing: [], alreadyStated: nearest !== null };
};
/** An answer that says the first rule states all of it, and that part of it is missing there. */
const contradiction = ({ storedRules }: Request) => ({
  schemaVersion: 1,
  nearest: storedRules![0]!.reference,
  missing: ["one minute"],
  alreadyStated: true,
});
const unrelated = () => ({
  schemaVersion: 2,
  sharedScope: false,
  olderRemains: [],
  relation: "unrelated",
  citations: [],
});
const agree = async () => ({ verdict: "agree" as const, reasonIds: [] });
const again = (
  root: string,
  ask: KnowledgeRuleScopeAsk | undefined,
  rule = AGAIN,
  body: Record<string, unknown> = {},
) => intake(root, { request: WORDS, ownerWords: [WORDS], ...body }, rule, agree, ask);

describe.each([
  ["files", committedRepository],
  ["the knowledge store", storeRepository],
])("intake of a rule the same message already gave, in %s (ADR-0979)", (_, repository) => {
  correctionScene();

  it("stores nothing and names the rule that states it", async () => {
    const root = await repository();
    const ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const { ask, asked } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    const { result, exitCode } = await again(root, ask);

    expect(exitCode).toBe(0);
    expect(result).toMatchObject({
      status: "current",
      ruleId,
      targetPath: pathOf(ruleId),
      candidate: null,
      reasonIds: expect.arrayContaining(["already_stated_from_same_words"]),
    });
    expect(asked(SAME_WORDS)).toBe(1);
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
    expect(formatIntake(result!, null)).toContain(`Stored no new rule: ${ruleId}`);
  });

  it("stores another rule of the same message", async () => {
    const root = await repository();
    const ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const { ask, asked } = model({ [SAME_WORDS]: statedBy("none of them") });

    const { result } = await again(root, ask);

    expect(result).toMatchObject({ status: "applied" });
    expect(result!.ruleId).not.toBe(ruleId);
    expect(asked(SAME_WORDS)).toBe(1);
  });

  it("asks nothing for a rule of another message", async () => {
    const root = await repository();
    await storedRule(root, OTHER_WORDS, FIRST, LONG_AGO);
    vi.setSystemTime(YESTERDAY);
    await recordOwnerTurn(root, {
      turn: WORDS,
      precedingAgentTurn: null,
      messageId: `msg_${"2".repeat(24)}`,
      now: YESTERDAY,
    });
    const { ask, asked } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    expect((await again(root, ask)).result).toMatchObject({ status: "applied" });
    expect(asked(SAME_WORDS)).toBe(0);
  });

  it.each([
    ["cannot be asked", undefined],
    ["contradicts itself", model({ [SAME_WORDS]: contradiction }).ask],
  ])("queues the owner's words when the check %s, and puts no rule in force", async (_why, ask) => {
    const root = await repository();
    await storedRule(root, WORDS, FIRST, YESTERDAY);

    const { result } = await again(root, ask);

    expect(result).toMatchObject({
      status: "queued",
      reasonIds: expect.arrayContaining(["same_words_unchecked"]),
    });
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(1);
    expect(await listDurableInstructionCandidates(root)).toEqual([]);
    expect(await readHeldCaptures(root)).toEqual([]);
  });

  it("compares a correction with no rule, the one it corrects or another of its message", async () => {
    const root = await repository();
    const corrects = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const none = model({ [SAME_WORDS]: statedBy("none of them") });
    await again(root, none.ask, instruction("Watch the clock", "Time every screen test."));
    expect(none.asked(SAME_WORDS)).toBe(1);
    const { ask, asked } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    const { result } = await again(root, ask, AGAIN, { corrects });

    expect(result).toMatchObject({ status: "applied", replacedPaths: [pathOf(corrects)] });
    expect(asked(SAME_WORDS)).toBe(0);
  });
});

describe("which stored rules intake compares (ADR-0979)", () => {
  correctionScene();

  it("names a rule that still waits as stored, not as in force", async () => {
    const root = await committedRepository();
    await execute("git", ["-C", root, "checkout", "-q", "-b", "topic"]);
    await recordOwnerTurn(root, {
      turn: WORDS,
      precedingAgentTurn: null,
      messageId: messageIdAt(YESTERDAY),
      now: YESTERDAY,
    });
    const waiting = (await again(root, undefined, FIRST)).result!;
    expect(waiting.status).toBe("stored");
    const { ask } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    const { result } = await again(root, ask);

    expect(result).toMatchObject({ status: "stored", ruleId: waiting.ruleId, candidate: null });
    expect(await listDurableInstructionCandidates(root)).toHaveLength(1);
  });

  it("leaves out a waiting correction, which can still settle without a rule", async () => {
    const root = await committedRepository();
    const corrects = await storedRule(root, WORDS, FIRST, YESTERDAY);
    await execute("git", ["-C", root, "checkout", "-q", "-b", "topic"]);
    const correction = instruction("Stop long tests", "Stop a screen test after a minute.");
    expect((await again(root, undefined, correction, { corrects })).result).toMatchObject({
      status: "stored",
    });
    expect(await listDurableInstructionCandidates(root)).toMatchObject([
      { restates: pathOf(corrects) },
    ]);
    const compared: string[][] = [];
    const { ask } = model({
      [SAME_WORDS]: (request) => {
        compared.push(request.storedRules!.map(({ title }) => title));
        return statedBy("none of them")(request);
      },
    });

    await again(root, ask);

    expect(compared).toEqual([[FIRST.title]]);
  });

  it("stores a rule that also rests on words the owner said later", async () => {
    const root = await storeRepository();
    const ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const later = "Yes, one minute for a screen test.";
    await recordOwnerTurn(root, {
      turn: later,
      precedingAgentTurn: null,
      messageId: messageIdAt(new Date()),
      now: new Date(),
    });
    const { ask } = model({ [SAME_WORDS]: statedBy(FIRST.title!), [CONFLICT]: unrelated });

    const { result } = await again(root, ask, AGAIN, { ownerWords: [WORDS, later] });

    expect(result).toMatchObject({
      status: "applied",
      heldReplacementPaths: [pathOf(ruleId)],
    });
  });
});

describe("intake of a rule that ends one which had replaced part of another (ADR-1063)", () => {
  correctionScene();
  const replaced = "Stop a build after ten minutes.";
  const older = instruction("Builds", `${replaced} Name the build that was stopped.`);
  const later = instruction("Tests", "Stop a build after twenty minutes.");
  const LATER_WORDS = "Twenty minutes for a build.";

  /** A stored rule, `later`, that had replaced `replaced` in the still older rule. */
  async function scene() {
    const root = await storeRepository();
    const olderId = await storedRule(root, OTHER_WORDS, older, LONG_AGO);
    const laterId = await storedRule(root, LATER_WORDS, later, YESTERDAY);
    const planning = (await readStoreInstructionPlanning(root))!;
    const storage = await openKnowledgeStoreStorage(root);
    try {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "statement-replaces-a-part",
        ruleId: laterId,
        text: (await planning.readRule(pathOf(laterId)))!,
        supersedes: [],
        checkedReplacedParts: [
          {
            ruleId: olderId,
            olderContentHash: sha256((await planning.readRule(pathOf(olderId)))!),
            sentences: [replaced],
            checkRef: sha256("a check"),
          },
        ],
      });
    } finally {
      await storage.close();
    }
    await recordOwnerTurn(root, {
      turn: WORDS,
      precedingAgentTurn: null,
      messageId: messageIdAt(new Date()),
      now: new Date(),
    });
    return { root, olderId, laterId };
  }
  const ending = { ...AGAIN, title: later.title };

  it.each([
    ["finds them apart", { [CONFLICT]: unrelated }, "unrelated"],
    ["fails", {}, "check_failed"],
  ])("says which sentences hold again when the check %s", async (_, answers, reason) => {
    const { root, olderId, laterId } = await scene();
    const { ask, asked } = model(answers);

    const { result } = await again(root, ask, {
      ...ending,
      operation: "replace",
      replaces: [pathOf(laterId)],
    });

    expect(asked(CONFLICT)).toBeGreaterThan(0);
    expect(result).toMatchObject({
      status: "applied",
      replacedPaths: [pathOf(laterId)],
      heldReplacementPaths: [pathOf(olderId)],
      heldReplacementKept: [{ ruleId: olderId, reason }],
      returnedParts: [{ ruleId: olderId, by: laterId, sentences: [replaced] }],
    });
    expect(formatIntake(result!, null)).toContain(
      `holds again: "${replaced}" in ${olderId}, since the rule that had replaced it, ${laterId}, ended;`,
    );
  });

  it("asks nothing about a rule it corrects, whose replaced parts pass on", async () => {
    const { root, olderId, laterId } = await scene();
    const { ask, asked } = model({ [CONFLICT]: unrelated });

    const { result, stderr } = await intake(
      root,
      { request: "Say it is for each build.", ownerWords: [LATER_WORDS], corrects: laterId },
      { ...later, title: "Build time", statement: "Stop each build after twenty minutes." },
      agree,
      ask,
    );

    expect(result, stderr).toMatchObject({
      status: "applied",
      replacedPaths: [pathOf(laterId)],
      heldReplacementPaths: [],
      returnedParts: [],
    });
    expect(asked(CONFLICT)).toBe(0);
    expect((await readStoreInstructionPlanning(root))!.partlyReplacedBy(result!.ruleId!)).toEqual([
      pathOf(olderId),
    ]);
  });
});

describe("intake of a rule that also ends another one (ADR-0979)", () => {
  correctionScene();

  it("says which rule it replaced only in part, which stays in force", async () => {
    const root = await storeRepository();
    const replaced = "Stop a build after ten minutes.";
    const body = `${replaced} Name the build that was stopped.`;
    const older = await storedRule(root, OTHER_WORDS, instruction("Builds", body), LONG_AGO);
    await recordOwnerTurn(root, {
      turn: WORDS,
      precedingAgentTurn: null,
      messageId: messageIdAt(new Date()),
      now: new Date(),
    });
    const { ask } = model({
      [SAME_WORDS]: statedBy(FIRST.title!),
      [CONFLICT]: () => ({
        schemaVersion: 2,
        sharedScope: true,
        relation: "contradict",
        citations: [
          { rule: "older", sentence: replaced },
          { rule: "newer", sentence: AGAIN.statement },
        ],
        olderRemains: ["Name the build that was stopped."],
      }),
    });

    const { result } = await again(root, ask, {
      ...AGAIN,
      operation: "replace",
      replaces: [pathOf(older)],
    });

    expect(result).toMatchObject({
      status: "applied",
      partlyReplacedPaths: [pathOf(older)],
      replacedPaths: [],
      heldReplacementPaths: [],
    });
    expect(formatIntake(result!, null)).toContain(
      `replaced in part, still in force: ${pathOf(older)}; see the sentences with lervo knowledge rules show <rule-id>\n`,
    );
  });

  it("is stored when it ends the other rule at once by keeping its title", async () => {
    const root = await storeRepository();
    const ended = await storedRule(root, OTHER_WORDS, instruction("Tests", OTHER_WORDS), LONG_AGO);
    await storedRule(root, WORDS, FIRST, YESTERDAY);
    const { ask } = model({ [SAME_WORDS]: statedBy(FIRST.title!), [CONFLICT]: unrelated });

    const { result } = await again(root, ask, {
      ...AGAIN,
      title: "Tests",
      operation: "replace",
      replaces: [pathOf(ended)],
    });

    expect(result).toMatchObject({ status: "applied", replacedPaths: [pathOf(ended)] });
  });

  it("is not compared with a rule of the same message that it ends at once", async () => {
    const root = await storeRepository();
    const ended = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const { ask, asked } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    const { result } = await again(root, ask, {
      ...AGAIN,
      title: FIRST.title,
      operation: "replace",
      replaces: [pathOf(ended)],
    });

    expect(result).toMatchObject({ status: "applied", replacedPaths: [pathOf(ended)] });
    expect(asked(SAME_WORDS)).toBe(0);
  });

  it("is stored, and the conflict check ends the rule from the same message that states it", async () => {
    const root = await storeRepository();
    const ended = await storedRule(root, OTHER_WORDS, instruction("Tests", OTHER_WORDS), LONG_AGO);
    const ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const replacing = { ...AGAIN, operation: "replace" as const, replaces: [pathOf(ended)] };
    const { ask, asked } = model({
      [SAME_WORDS]: statedBy(FIRST.title!),
      [CONFLICT]: unrelated,
    });

    const { result } = await again(root, ask, replacing);

    expect(result).toMatchObject({ status: "applied" });
    expect(result!.heldReplacementPaths.sort()).toEqual([pathOf(ended), pathOf(ruleId)].sort());
    expect(asked(CONFLICT)).toBe(2);
  });

  it("keeps a rule whose title it repeats, which could state more", async () => {
    const root = await storeRepository();
    const ended = await storedRule(root, OTHER_WORDS, instruction("Tests", OTHER_WORDS), LONG_AGO);
    const ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
    const { ask } = model({ [SAME_WORDS]: statedBy(FIRST.title!) });

    const { result } = await again(root, ask, {
      ...AGAIN,
      title: FIRST.title,
      operation: "replace",
      replaces: [pathOf(ended)],
    });

    expect(result).toMatchObject({ status: "applied", replacedPaths: [] });
    expect(result!.heldReplacementPaths).toEqual([pathOf(ended)]);
    expect(result!.ruleId).not.toBe(ruleId);
  });

  it("finds a rule another writer stored while the held rule was judged", async () => {
    const root = await storeRepository();
    const ended = await storedRule(root, OTHER_WORDS, instruction("Tests", OTHER_WORDS), LONG_AGO);
    await recordOwnerTurn(root, {
      turn: WORDS,
      precedingAgentTurn: null,
      messageId: messageIdAt(YESTERDAY),
      now: YESTERDAY,
    });
    const replacing = { ...AGAIN, operation: "replace" as const, replaces: [pathOf(ended)] };
    const { ask: answer, asked } = model({
      [SAME_WORDS]: statedBy(FIRST.title!),
      [CONFLICT]: unrelated,
    });
    let ruleId: string | null = null;

    const { result } = await again(
      root,
      async (call) => {
        if ((call.request as Request).task === CONFLICT && ruleId === null)
          ruleId = await storedRule(root, WORDS, FIRST, YESTERDAY);
        return answer(call);
      },
      replacing,
    );

    expect(asked(SAME_WORDS)).toBe(1);
    expect(result!.heldReplacementPaths).toContain(pathOf(ruleId!));
  });
});

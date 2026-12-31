import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  changeKnowledgeRule,
  claimLineCheck,
  finishLineCheck,
  readSendBackRecord,
  type JudgedWords,
} from "@lervo/repository-knowledge-runtime";
import { knowledgeStoreDirectory, openKnowledgeStoreStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OWNER_RULE_MAY_HAVE_ENDED } from "../src/ended-owner-rules.js";
import { sendBackWithinHook } from "../src/rule-send-back-delivery.js";
import { causeOf, clockOfTheTest, limitedTo, toldBy } from "./hook-delivery-fixture.js";
import { migrateRulesToStore, storeCommandRepository } from "./knowledge-store-command-fixture.js";

/** Whether the rules' store answers, and what a caller that finds it silent is told. */
const rulesStore = vi.hoisted(() => ({ silent: false, asked: () => undefined as void }));
vi.mock("@lervo/project-storage", async (original) => {
  const real = await original<typeof import("@lervo/project-storage")>();
  const open: typeof real.openReadOnlyKnowledgeStoreStorage = (...input) => {
    if (!rulesStore.silent) return real.openReadOnlyKnowledgeStoreStorage(...input);
    rulesStore.asked();
    return new Promise(() => undefined);
  };
  return { ...real, openReadOnlyKnowledgeStoreStorage: open };
});

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-send-back-home-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});
afterEach(async () => {
  rulesStore.silent = false;
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-20T09:00:00.000Z");
const session = { provider: "claude" as const, providerSessionId: "session-1" };
const RULE_TEXT = "Conversation language is Korean, without exception.";

const ENDED = `rule_${"d".repeat(24)}`;
const REPLACED = `rule_${"b".repeat(24)}`;
const KEPT = `rule_${"c".repeat(24)}`;

/** A repository whose owner ended one rule, replaced another by a third, and keeps the third. */
async function repositoryWithEndedRules(): Promise<string> {
  const root = await storeCommandRepository(roots, "# Rule a\n");
  await migrateRulesToStore(
    root,
    new Map([ENDED, REPLACED, KEPT].map((ruleId) => [ruleId, `# ${ruleId}\n\nKeep it.\n`])),
    home,
  );
  const storage = await openKnowledgeStoreStorage(root, { home });
  try {
    for (const [ruleId, ending] of [
      [ENDED, { toState: "retired", reason: "owner_said" }],
      [REPLACED, { toState: "superseded", reason: "newer_statement", supersededBy: KEPT }],
    ] as const)
      await changeKnowledgeRule(storage, {
        ruleId,
        now,
        request: { kind: "state", by: "owner", evidenceRefs: [], ...ending },
      });
  } finally {
    await storage.close();
  }
  return root;
}

const marks = async (root: string) =>
  (await readSendBackRecord(root, session))!.sendBacks.map((item) => [
    item.quote,
    item.endedAt !== undefined,
    item.deliveredAt !== undefined,
  ]);

/**
 * A session whose line check found `quotes` broken in its transcript. From its return only the test
 * moves the clock, so a busy machine cannot use up the time a delivery has.
 */
async function sessionWithBreaks(
  quotes: string[],
  { root: given, ruleIds = [] }: { root?: string; ruleIds?: readonly string[] } = {},
) {
  const root = given ?? (await mkdtemp(resolve(tmpdir(), "lervo-send-back-delivery-")));
  if (given === undefined) roots.push(root);
  const transcriptPath = resolve(root, "session.jsonl");
  await writeFile(transcriptPath, "{}\n".repeat(10));
  const size = (await stat(transcriptPath)).size;
  if (quotes.length > 0) {
    const claim = await claimLineCheck(
      root,
      session,
      { path: transcriptPath, size, ownStart: 0, now },
      { waitMs: 200 },
    );
    const violations = quotes.map((quote, at) => ({
      ruleId: ruleIds[at] ?? "rule_language",
      quote,
    }));
    const judged: JudgedWords = {
      source: "line_check",
      path: transcriptPath,
      range: { start: 0, end: size },
      subjects: new Map(violations.map(({ ruleId }) => [ruleId, RULE_TEXT])),
      violations,
      send: violations,
      words: true,
      now,
    };
    await finishLineCheck(
      root,
      session,
      claim!,
      { end: size, unchecked: 0, retold: 0, judged },
      { waitMs: 200, now },
    );
  }
  await writeFile(transcriptPath, "{}\n".repeat(12));
  const { size: grown } = await stat(transcriptPath);
  clockOfTheTest();
  return {
    root,
    input: { ...session, evidenceRoot: root, transcriptPath, now, asksPromises: true },
    size: grown,
  };
}

describe("a tool call that delivers the session's send-backs (ADR-0854)", () => {
  it("denies one call with the rule and the words, and lets the next one run", async () => {
    const { root, input, size } = await sessionWithBreaks(["Now the diffs."]);
    const reason = await toldBy(sendBackWithinHook(input, () => true));
    expect(reason).toContain("denied this one call");
    expect(reason).toContain(`Owner rule rule_language: "${RULE_TEXT}"`);
    expect(reason).toContain('Your words: "Now the diffs."');
    expect((await readSendBackRecord(root, session))?.sendBacks).toMatchObject([
      { deliveredAt: now.toISOString(), deliveredOffset: size, outcome: "pending" },
    ]);
    expect(await toldBy(sendBackWithinHook(input, () => true))).toBeNull();
  });

  it("takes a delivery back when the hook stopped waiting before it answered", async () => {
    const { root, input } = await sessionWithBreaks(["Now the diffs."]);
    // The hook still waits when the record is read and changed, and no longer when it answers.
    let asked = 0;
    expect(await causeOf(sendBackWithinHook(input, () => (asked += 1) <= 2))).toBe("deadline");
    const [item] = (await readSendBackRecord(root, session))!.sendBacks;
    expect(item!.deliveredAt).toBeUndefined();
    expect(item!.deliveredOffset).toBeUndefined();
    // So the next call delivers it.
    expect(await toldBy(sendBackWithinHook(input, () => true))).toContain("Now the diffs.");
  });

  it("delivers nothing and writes nothing for a session with nothing to send back", async () => {
    const { root, input } = await sessionWithBreaks([]);
    expect(await toldBy(sendBackWithinHook(input, () => true))).toBeNull();
    expect(await readdir(root)).toEqual(["session.jsonl"]);
  });

  it("does not finish for a transcript that is not there, and keeps it for a later call", async () => {
    const { root, input } = await sessionWithBreaks(["Now the diffs."]);
    const gone = { ...input, transcriptPath: resolve(root, "gone.jsonl") };
    expect(await sendBackWithinHook(gone, () => true)).toEqual({
      status: "unfinished",
      unfinished: { delivery: "send_back", cause: "failed", kind: "Error:ENOENT" },
    });
    expect((await readSendBackRecord(root, session))!.sendBacks[0]!.deliveredAt).toBeUndefined();
  });
});

describe("a tool call after the owner ended a rule its send-backs name (ADR-0955)", () => {
  it("is not denied for an ended or replaced rule, and the record says why", async () => {
    const root = await repositoryWithEndedRules();
    const { input } = await sessionWithBreaks(["One.", "Two."], {
      root,
      ruleIds: [ENDED, REPLACED],
    });
    expect(await toldBy(sendBackWithinHook(input, () => true))).toBeNull();
    expect(await marks(root)).toEqual([
      ["One.", true, false],
      ["Two.", true, false],
    ]);
  });

  it("is denied for the rule in force alone, though the ended ones came first", async () => {
    const root = await repositoryWithEndedRules();
    const { input } = await sessionWithBreaks(["One.", "Two.", "Three.", "Four."], {
      root,
      ruleIds: [ENDED, ENDED, REPLACED, KEPT],
    });
    const reason = await toldBy(sendBackWithinHook(input, () => true));
    expect(reason).toContain(`Owner rule ${KEPT}:`);
    expect(reason).toContain("words you already wrote break an owner rule.");
    expect(reason).not.toContain(ENDED);
    expect(reason).not.toContain(REPLACED);
    expect(reason).not.toContain(OWNER_RULE_MAY_HAVE_ENDED);
    expect(await marks(root)).toEqual([
      ["One.", true, false],
      ["Two.", true, false],
      ["Three.", true, false],
      ["Four.", false, true],
    ]);
  });

  it("is denied with the doubt said when the rules cannot be read, and marks none ended", async () => {
    const root = await repositoryWithEndedRules();
    const { input } = await sessionWithBreaks(["One."], { root, ruleIds: [ENDED] });
    await rm(knowledgeStoreDirectory("prj_knowledgecmd01", home), { recursive: true });
    const reason = await toldBy(sendBackWithinHook(input, () => true));
    expect(reason).toContain(`Owner rule ${ENDED}: "${RULE_TEXT}" ${OWNER_RULE_MAY_HAVE_ENDED}`);
    expect(await marks(root)).toEqual([["One.", false, true]]);
  });

  it("waits its limit for the rules, then is denied with the doubt said", async () => {
    limitedTo({ sendBack: 500, ruleStanding: 200 });
    const root = await repositoryWithEndedRules();
    const { input } = await sessionWithBreaks(["One."], { root, ruleIds: [KEPT] });
    const asked = new Promise<void>((done) => (rulesStore.asked = done));
    rulesStore.silent = true;
    let answered = false;
    const call = toldBy(sendBackWithinHook(input, () => true)).finally(() => (answered = true));
    await asked;
    await vi.advanceTimersByTimeAsync(199);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    // The clock stands still from here: a read with no limit of its own would never let it answer.
    const reason = await call;
    expect(reason).toContain(`Owner rule ${KEPT}: "${RULE_TEXT}" ${OWNER_RULE_MAY_HAVE_ENDED}`);
    expect(await marks(root)).toEqual([["One.", false, true]]);
  });

  it("lets the call run once its own time is over, and keeps the send-back for the next", async () => {
    limitedTo({ sendBack: 500, ruleStanding: 200 });
    const root = await repositoryWithEndedRules();
    const { input } = await sessionWithBreaks(["One."], { root, ruleIds: [KEPT] });
    const asked = new Promise<void>((done) => (rulesStore.asked = done));
    rulesStore.silent = true;
    const call = causeOf(sendBackWithinHook(input, () => true));
    await asked;
    // In one step, so the delivery cannot go on between the end of the rules' wait and its own.
    vi.advanceTimersByTime(500);
    expect(await call).toBe("deadline");
    expect(await marks(root)).toEqual([["One.", false, false]]);
  });
});

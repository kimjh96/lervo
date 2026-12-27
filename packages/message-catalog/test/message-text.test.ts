import { describe, expect, it } from "vitest";

import { messageText, type MessageId, type MessageValues } from "../src/index.js";
import english from "../src/messages.en.json" with { type: "json" };

const landed = {
  itemId: "pli_1",
  head: "head",
  shortHead: "hea",
  merge: "yes",
  commit: "merged",
  approved: "approved",
  shortApproved: "app",
};

/** Values that show every part a message can show; a message added without a row fails the types. */
const SHOWN: Readonly<Record<MessageId, MessageValues>> = {
  "attention.canonicalReview.next": {},
  "attention.ownerTurnStep.instruction": { step: "s", failures: 2, firstAt: "t", code: "c" },
  "attention.ownerTurnStep.next": { step: "s" },
  "health.find": {
    turns: "counted",
    selectedTurns: 1,
    turnCount: 2,
    cited: 3,
    citedUnknown: 4,
    injection: "known",
    injectedAgo: "1d",
    references: 5,
    reach: "shorter",
    countedFor: "2d",
    named: 6,
    noQuery: 7,
    queryUnknown: 8,
    selected: 9,
    missed: 10,
    governed: 11,
    missedUnknown: 12,
    unjudged: 19,
    untold: 13,
    codePaths: 14,
    namedPaths: 15,
    replay: "run",
    replayCases: 16,
    recall: 17,
    precision: 18,
  },
  "hookTimes.band.none": { band: "1 to 2" },
  "hookTimes.beside.heading": {},
  "hookTimes.load.heading": {},
  "knowledgeCycleSlot.summary": {
    holder: "named",
    repository: "/r",
    heldSince: "t",
    bound: "past",
    step: "known",
    stepName: "s",
    stepSince: "t",
    waiting: 1,
    waitingSince: "t",
  },
  "knowledgeGate.checkFailed.refused": { action: "commit", error: "Error" },
  "knowledgeGate.checkFailed.noProject": { action: "commit", error: "Error" },
  "knowledgeGate.checkFailed.person": { action: "commit", error: "Error" },
  "knowledgeGate.hook.deadline": { action: "commit", seconds: 2 },
  "knowledgeGate.hook.gateFailed": { action: "commit" },
  "knowledgeGate.hook.gateFailed.person": { action: "commit" },
  "knowledgeGate.hook.lervoMissing": { action: "commit", hook: "/h" },
  "knowledgeGate.hook.lervoMissing.person": { action: "commit", hook: "/h" },
  "landedReview.findReviewer.doneWhen": landed,
  "landedReview.findReviewer.title": landed,
  "landedReview.historyUnknown.doneWhen": landed,
  "landedReview.historyUnknown.title": landed,
  "landedReview.notApproved.doneWhen": landed,
  "landedReview.notApproved.title": landed,
  "landedReview.pastApproval.doneWhen": landed,
  "landedReview.pastApproval.title": landed,
  "landedReview.withoutApproved.doneWhen": landed,
  "landedReview.withoutApproved.title": landed,
  "work.agentPlace": { agentId: "agt_1", workspaceId: "wsp_1" },
  "work.alreadyOpen": { itemId: "pli_1", title: "t" },
  "work.changed.accepted": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.ask": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.assign": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.done": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.drop": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.next": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.return": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changed.wait": { itemId: "pli_1", title: "t", forOwner: "yes" },
  "work.changedMeanwhile": {},
  "work.list.given": {},
  "work.list.none": {},
  "work.list.ownerHeld": {},
  "work.list.waiting": {},
  "work.list.waitingForOwner": {},
  "work.list.with": { party: "a" },
  "work.list.yourMove": {},
  "work.ownerAsked": { itemId: "pli_1", title: "t" },
  "work.questionUpdated": { itemId: "pli_1", title: "t" },
  "work.sentUp.handOver": { itemId: "pli_1", title: "t", receiver: "a", worker: "b" },
  "work.sentUp.return": { itemId: "pli_1", title: "t", receiver: "a", worker: "b", times: 2 },
  "workRefusal.work_circle": {},
  "workRefusal.work_ended": {},
  "workRefusal.work_lift_off_main": {},
  "workRefusal.work_next_not_yours": {},
  "workRefusal.work_next_too_many": { maximumNextSteps: 2 },
  "workRefusal.work_not_above": {},
  "workRefusal.work_not_approved": {},
  "workRefusal.work_not_yours": {},
  "workRefusal.work_open_elsewhere": {},
  "workRefusal.work_open_other_origin": {},
  "workRefusal.work_own_review": {},
  "workRefusal.work_parent_not_yours": {},
  "workRefusal.work_result_unapproved": {},
  "workRefusal.work_same_worker": {},
  "workRefusal.work_stopped": {},
  "workRefusal.work_stopped_gone": {},
  "workRefusal.work_take_has_no_verdict": {},
  "workRefusal.work_take_off_main": {},
  "workRefusal.work_unknown": {},
  "workRefusal.work_upward": {},
  "workRefusal.work_verdict_needed": {},
  "workRefusal.work_waits": {},
  "workRefusal.work_with_owner": {},
  "workRefusal.work_worker_gone": {},
  "workRefusal.work_you_are_stopped": {},
  "workUsage.actionUnknown": {},
  "workUsage.answerAndReason": {},
  "workUsage.answerWords": { maximum: 2 },
  "workUsage.approveAndProblem": {},
  "workUsage.approvedCommitMissing": {},
  "workUsage.askEmpty": {},
  "workUsage.askReceiver": {},
  "workUsage.checkMissing": { action: "tested" },
  "workUsage.doneEmpty": {},
  "workUsage.handOverOption": { option: "title" },
  "workUsage.handsOver": {},
  "workUsage.itemCount": { action: "list", items: "none" },
  "workUsage.itemMissing": {},
  "workUsage.jsonNotTaken": { action: "tested" },
  "workUsage.learnedMissing": {},
  "workUsage.learnedOptionAlone": { option: "learned-path" },
  "workUsage.learnedSubjectTwice": {},
  "workUsage.lineWords": { option: "--title", maximum: 2 },
  "workUsage.linkIds": {},
  "workUsage.messageWords": { maximum: 2 },
  "workUsage.newStepWithoutTitle": {},
  "workUsage.nextStepsMissing": {},
  "workUsage.nextStepsTooMany": { maximum: 2 },
  "workUsage.noneAlone": {},
  "workUsage.notWorkId": { value: "x" },
  "workUsage.note.answer": {},
  "workUsage.note.askOwner": {},
  "workUsage.note.caller": {},
  "workUsage.note.from": {},
  "workUsage.note.installed": {},
  "workUsage.note.learned": {},
  "workUsage.note.message": {},
  "workUsage.note.newWork": {},
  "workUsage.note.next": {},
  "workUsage.note.problem": {},
  "workUsage.note.question": {},
  "workUsage.note.reason": {},
  "workUsage.note.ruleResults": {},
  "workUsage.note.tested": {},
  "workUsage.note.wait": { maximumHours: 2 },
  "workUsage.optionNotTaken": { action: "list", option: "to" },
  "workUsage.ownerQuestionOptions": {},
  "workUsage.ownerQuestionTitle": {},
  "workUsage.problemReason": { maximum: 2 },
  "workUsage.programNotTaken": { action: "done" },
  "workUsage.questionWords": { maximum: 2 },
  "workUsage.returnReason": { maximum: 2 },
  "workUsage.turnWithoutWork": {},
  "knowledgeDelivery.unrecorded": {},
  "knowledgeGate.hook.notExecutable": { action: "commit", hook: "h" },
  "workWords.busy": {},
  "workWords.called": { agentId: "a", itemId: "i" },
  "workWords.leftBehind": { itemIds: "i", why: "w" },
  "workWords.notKept": { missed: "m" },
  "workWords.reachedNobody": {},
  "workWords.unneeded": { option: "o" },
  "workWords.unreached": { called: "c", option: "o" },
  "workWords.unsent": {},
  "workWords.wordless": { called: "c", action: "return" },
};

describe("messageText", () => {
  it("has values for every message of the catalog", () => {
    expect(Object.keys(SHOWN).sort()).toEqual(Object.keys(english).sort());
  });

  it.each(Object.keys(SHOWN) as MessageId[])("shows %s whole, and says what it is for", (id) => {
    expect(messageText(id, SHOWN[id])).not.toMatch(/[{}]|undefined/u);
    expect(english[id].description).not.toBe("");
  });

  it("shows a number as its plain digits and a path as it is written", () => {
    expect(
      messageText("attention.ownerTurnStep.instruction", {
        ...SHOWN["attention.ownerTurnStep.instruction"],
        failures: 12_345,
      }),
    ).toContain("failed 12345 times");
    expect(messageText("hookTimes.band.none", { band: "<b>'{x}'" })).toBe(
      "<b>'{x}': none answered",
    );
  });

  it("counts one failure as once, and says when each owner-turn step runs again", () => {
    const failed = SHOWN["attention.ownerTurnStep.instruction"];
    expect(
      messageText("attention.ownerTurnStep.instruction", { ...failed, failures: 1 }),
    ).toContain("The owner-turn step s failed once since t,");
    const next = (step: string) => messageText("attention.ownerTurnStep.next", { step });
    expect(next("placement_mark")).toContain(
      "Run placement_mark again when the next owner rule is applied without a scope;",
    );
    expect(next("rule_report")).toContain(
      "Run rule_report again in the knowledge resident's next cycle;",
    );
  });

  it("says unknown for a count Lervo does not have, without a percent sign", () => {
    const uncounted = "uncounted";
    const shown = messageText("health.find", {
      ...SHOWN["health.find"],
      selectedTurns: uncounted,
      cited: uncounted,
      namedPaths: uncounted,
      recall: uncounted,
      precision: uncounted,
    });
    expect(shown).toContain("unknown/2 turns selected governing documents, unknown cited");
    expect(shown).toContain("unknown/14 changed code paths");
    expect(shown).toContain("recall unknown, precision unknown");
    expect(messageText("health.find", SHOWN["health.find"])).toContain("recall 17%, precision 18%");
  });

  it("refuses a value the shown text needs, and needs none for a part it leaves out", () => {
    expect(() => messageText("hookTimes.band.none")).toThrow(/band/u);
    expect(
      messageText("knowledgeCycleSlot.summary", {
        holder: "unnamed",
        heldSince: "t",
        bound: "within",
        step: "unknown",
        waiting: 0,
        waitingSince: "t",
      }),
    ).toBe(
      "a repository this host does not name holds it since t · step unknown · 0 waiting since t",
    );
  });
});

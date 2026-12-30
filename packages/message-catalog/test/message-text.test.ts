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
  "agentInstruction.added": { kind: "focus", agent: "Noel" },
  "agentInstruction.notChanged.refused": { agent: "Noel", code: "c" },
  "agentInstruction.notChanged.saidLater": { agent: "Noel" },
  "agentInstruction.notChanged.unclear": { agent: "Noel" },
  "agentInstruction.replaced": { kind: "focus", agent: "Noel" },
  "agentInstruction.reviewer": {},
  "agentMemory.lessonFiles.reason": { marked: 2, kept: 1, version: 7 },
  "agentMemory.lessonFiles.reviewer": {},
  "agentMemory.lessonFiles.undo": { version: 7 },
  "attention.canonicalReview.next": {},
  "attention.hookDelivery.actor": {},
  "attention.hookDelivery.instruction": { count: 2, countedFrom: "t", causes: "c", untold: 1 },
  "attention.hookDelivery.next": { untold: 1 },
  "attention.hookDelivery.summary": { count: 2, causes: "c", countedFrom: "t" },
  "attention.hookDelivery.summaryUnknown": {},
  "attention.hookDelivery.unreadable": { path: "p" },
  "attention.linkedWorktreeHooks.instruction": {
    listing: "listed",
    interrupted: 1,
    outdated: 2,
    unreadable: 1,
  },
  "attention.linkedWorktreeHooks.repairNext": { command: "c", more: 2 },
  "attention.linkedWorktreeHooks.summary": {
    listing: "listed",
    interrupted: 1,
    outdated: 2,
    unreadable: 1,
    paths: "p",
  },
  "attention.linkedWorktreeHooks.unlistedNext": {},
  "attention.linkedWorktreeHooks.unreadableNext": { path: "p" },
  "attention.ownerTurnStep.instruction": { step: "s", failures: 2, firstAt: "t", code: "c" },
  "attention.ownerTurnStep.next": { step: "s" },
  "attention.stoppedPreparation.detail": { cache: "c", cause: "w", at: "t" },
  "attention.stoppedPreparation.directoryUnsafeNext": { caches: "p" },
  "attention.stoppedPreparation.oversizeNext": {},
  "attention.stoppedPreparation.unreadDetail": { path: "p", reason: "r" },
  "attention.stoppedPreparation.unreadNext": {},
  "attention.stoppedPreparation.writeFailedNext": { caches: "p" },
  "attention.terminalIntegration.blocked": { files: "f" },
  "attention.terminalIntegration.blockedNext": { command: "c" },
  "attention.terminalIntegration.stale": {},
  "attention.terminalIntegration.staleNext": { command: "c" },
  "attention.unreadConvergenceSource.instruction": { source: "stage_holds", cause: "c" },
  "attention.unreadConvergenceSource.next": { command: "c" },
  "context.outdatedWorktreeHooks": { count: 2, command: "c" },
  "context.outdatedWorktreeHooksPointer": { count: 2 },
  "continuity.residentHealthDamaged.remediation": { path: "p", cause: "c" },
  "continuity.residentHealthUnread.remediation": { path: "p", cause: "c" },
  "freshness.background.confirmed": { path: "a.md", reasons: "r" },
  "freshness.background.differs": { paths: "a.md" },
  "freshness.background.differsUnknown": {},
  "freshness.background.idRequired": {},
  "freshness.background.noView": {},
  "freshness.background.none": {},
  "freshness.background.notAsked": { question: "kfq_1" },
  "freshness.background.notKept": { path: "docs/a.md" },
  "freshness.background.notFor": { action: "status" },
  "freshness.background.place": { root: "/r" },
  "freshness.background.stillAsked": { path: "a.md", count: 2 },
  "freshness.background.subject": {},
  "freshness.background.takesNoPath": {},
  "freshness.background.unreadable": {},
  "freshness.background.unreadableDocument": {},
  "freshness.check.notRecorded": {},
  "freshness.check.turn": {
    ran: "recorded",
    lastRanAt: "2026-12-29T05:51:38.201Z",
    turn: "waiting",
    waitingSince: "2026-12-29T07:14:00.000Z",
  },
  "freshness.check.unreadable": {},
  "freshness.review.disagreed": { reason: "The limit is 2 now." },
  "freshness.review.hunkDisagreed": { hunk: "kfh_1", reason: "v4 is not released." },
  "freshness.status.listed": { count: 2 },
  "freshness.status.narrowed": { count: 2 },
  "freshness.status.viewRecoveries": {
    settled: 2,
    reset: 1,
    at: "2026-12-30T09:00:00.000Z",
    reason: "knowledge_recovery_invalid",
  },
  "freshness.status.viewRecoveriesUnreadable": {
    code: "knowledge_store_view_recoveries_unreadable",
    path: "/repo/.lervo/state/knowledge/store-view/recoveries.json",
  },
  "health.refresh": {
    state: "failed",
    code: "git_ignored_paths_unavailable",
    ago: "42m",
    took: "25m",
  },
  "health.brokenLinks": { broken: 1, backlinks: 2 },
  "health.unlinked": {
    open: 9,
    alone: 2,
    asked: "batch",
    itemId: "pli_1",
    held: 8,
    cause: "failed",
    code: "c",
  },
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
  "hookDelivery.missUnrecorded": { reason: "r", deliveries: "d" },
  "hookDelivery.unfinished.repositoryHooks": { code: "c" },
  "hookDelivery.unfinished.sendBack": { code: "c" },
  "hookDelivery.unfinished.workChange": { code: "c", cause: "deadline" },
  "hookDelivery.unfinished.writtenSendBack": { code: "c" },
  "hookTimes.band.none": { band: "1 to 2" },
  "hookTimes.beside.heading": {},
  "hookTimes.load.heading": {},
  "hookTimes.stages.beside.band": {
    handler: "knowledge",
    beside: "1",
    answered: "2",
    run: "3.0",
    cpu: "1.0",
    unnamed: "0.5",
  },
  "hookTimes.stages.beside.heading": {},
  "instructionCapture.contentWait": { count: 2, causes: "EACCES" },
  "instructionCapture.contentWait.step": {},
  "knowledgeBundle.failed": {
    code: "knowledge_plan_stale",
    detail: "a file changed since the plan",
    known: "true",
    repository: "/repositories/example",
  },
  "knowledgeBundle.held": { code: "knowledge_plan_blocked", repository: "/repositories/example" },
  "knowledgeBundle.rebuilt": { files: 26, repository: "/repositories/example" },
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
  "knowledgeStore.contentUnreadNow": { code: "EIO" },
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
  "ownerRule.intake.partlyReplaced": { paths: "p" },
  "ownerRule.intake.returned": { sentences: "s", ruleId: "r", by: "b" },
  "ownerRule.learned.changeUnread": { ruleId: "r" },
  "ownerRule.learned.reviewed": {
    outcome: "replaced",
    ruleId: "r",
    by: "b",
    returnedCount: 1,
    returned: "o",
    profile: "unread",
  },
  "ownerRule.learned.stored": {
    titled: "yes",
    title: "t",
    path: "p",
    text: "unread",
    replacedCount: 1,
    replaced: "r",
    partlyCount: 1,
    partly: "q",
    returnedCount: 1,
    returned: "v",
    profile: "unread",
    keptCount: 1,
    kept: "k",
  },
  "ownerRule.related.partEnded": { endsWhen: "e", sentences: "s", ruleId: "r" },
  "ownerRule.related.partlyReplacedBy": { by: "b", sentences: "s", ruleId: "r" },
  "ownerRule.related.partlyReplaces": { rules: "r" },
  "ownerRule.related.returned": { sentences: "s", ruleId: "r", by: "b" },
  "ownerRule.related.unreadable": { rules: "r" },
  "ownerRule.profileStartedAgain": { ruleId: "r", why: "w" },
  "ownerRule.profileVersionNotAProfile": {},
  "ownerRule.profileVersionUnread": { version: 2, ruleId: "r", why: "w" },
  "ownerRule.shown.ended": {},
  "ownerRule.shown.profileUnread": {},
  "ownerRules.promiseCovered": {},
  "ownerRules.promiseMayBeCovered": { code: "check_unanswered" },
  "ownerRules.promisesCovered": { count: 2 },
  "ownerRules.retoldMessages": { count: 7 },
  "ownerRules.retoldNotCounted": { count: 1 },
  "ownerRules.sendBacks": {
    total: 6,
    sessions: 2,
    kept: 1,
    brokenAgain: 1,
    pending: 1,
    undelivered: 1,
    ruleEnded: 1,
    covered: "1 not delivered: a record opened since covers it",
  },
  "preparation.stoppedUnrecorded": { cache: "c", code: "e", reason: "w" },
  "preparation.stoppedUnremoved": { record: "r", reason: "w" },
  "sentBackLesson.onFolders": { files: 513, limit: 512 },
  "turn.heldUnended": { failure: "e" },
  "turn.heldUnread": { failure: "e" },
  "turn.heldUnrecorded": { failure: "e" },
  "turn.stoppedUnread": { failure: "e" },
  "turn.stoppedUnrecorded": { failure: "e" },
  "turnLines.governance": {},
  "turnLines.learned": {},
  "turnLines.leftOut": { items: "i" },
  "turnLines.pointer": {},
  "turnLines.repeat": {},
  "turnLines.summary": {},
  "turnLines.suspect": {},
  "turnLines.turnEnd": {},
  "turnLines.unlinked": {},
  "turnLines.work": {},
  "unlinked.action.unknown": {},
  "unlinked.alone.kept": { path: "a.md" },
  "unlinked.alone.notUnlinked": { path: "a.md" },
  "unlinked.alone.reasonTooLong": { limit: 240 },
  "unlinked.alone.usage": {},
  "unlinked.list.alone": { alone: 1 },
  "unlinked.list.asked": { itemId: "pli_1", open: 1 },
  "unlinked.list.document": { path: "a.md", given: "reason", reason: "r" },
  "unlinked.list.total": { total: 1 },
  "unlinked.list.waiting": { waiting: 1 },
  "unlinked.notice.document": { path: "a.md", place: "elsewhere", root: "/r" },
  "unlinked.notice.lastTurn": { count: 1, waysOut: "w" },
  "unlinked.notice.more": { more: 1 },
  "unlinked.notice.older": { count: 1, waysOut: "w" },
  "unlinked.notice.own": { count: 1, waysOut: "w" },
  "unlinked.stateUnread": {},
  "unlinked.turnEnd.notAsked": { failure: "f" },
  "unlinked.waysOut": {},
  "unlinked.webUnread": { failure: "f" },
  "workApproved.answer": { answer: "yes", commit: "c" },
  "workApproved.commitUnknown": { commit: "c" },
  "workApproved.makers": { known: "yes", makers: "agt_1" },
  "workApproved.noWork": {},
  "workApproved.verdict": {
    kind: "approval",
    reviewer: "r",
    itemId: "pli_1",
    at: "t",
    named: "yes",
    commit: "c",
  },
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

// ADR-0945: the attention items and their lines count what both paths sent back, and say what they
// could not count.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  TURN_JUDGMENT_RECORD_PATH,
  updateSendBackRecord,
  writeTurnJudgments,
  type RuleSendBack,
  type RuleSendBackRecord,
  type SendBackRead,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ownerRuleSendBackSummary,
  uncountedSendBackSummary,
} from "../src/owner-rule-send-back-summary.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";
import {
  ownerRuleTurnStep,
  readOwnerRuleTurnAttention,
  ruleComplianceUncheckedItems,
} from "../src/turn-judgment-attention.js";
import { storeCommandRepository } from "./knowledge-store-command-fixture.js";
import { SESSION_RECORDS } from "./session-record-fixture.js";

const RULE = "rule_c57d";
const now = new Date("2026-12-24T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const dayStart = hoursAgo(24);

const entry = (overrides: Partial<TurnJudgmentEntry> = {}): TurnJudgmentEntry => ({
  turnKey: "turn-1",
  at: hoursAgo(3),
  updatedAt: hoursAgo(3),
  agentId: "agt_noel",
  sessionDigest: "sha256:s",
  turnDigest: "sha256:t",
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [],
  transcript: { path: "/t.jsonl", start: 0, end: 100 },
  ...overrides,
});
const violation = {
  ruleId: RULE,
  kind: "message" as const,
  index: 0,
  quote: "Now the diffs.",
  judgmentDigest: "sha256:j",
  checkDigest: "sha256:c",
};
const item = (overrides: Partial<RuleSendBack> = {}): RuleSendBack => ({
  id: "rsb_1",
  source: "turn_judgment",
  ruleId: RULE,
  rule: "Record each promise.",
  quote: "Later I will.",
  path: "/t.jsonl",
  range: { start: 0, end: 100 },
  foundAt: hoursAgo(2),
  outcome: "pending",
  ...overrides,
});
const record = (sendBacks: RuleSendBack[]): RuleSendBackRecord => ({
  provider: "claude",
  transcriptPath: null,
  checkedTo: 0,
  unchecked: { stretches: 0, bytes: 0 },
  sendBacks,
  updatedAt: now.toISOString(),
});
const delivered = (outcome: RuleSendBack["outcome"], times: number) =>
  Array.from({ length: times }, () =>
    item({ outcome, deliveredAt: hoursAgo(1), deliveredOffset: 200 }),
  );
const read = (sendBacks: RuleSendBack[], unreadable = 0): SendBackRead => ({
  records: [record(sendBacks)],
  unreadable,
});
const heldPutRight = entry({
  turnKey: "turn-held",
  violations: [violation],
  held: true,
  heldFor: [RULE],
  afterHold: { status: "judged", violations: [] },
});
const heldUnjudged = entry({
  turnKey: "turn-unjudged",
  violations: [violation],
  held: true,
  heldFor: [RULE],
  afterHold: { status: "unchecked", reason: "budget", violations: [] },
});

describe("owner_rule_violated counts both paths (ADR-0945)", () => {
  const both = read([
    ...delivered("kept", 4),
    ...delivered("broken_again", 2),
    ...delivered("pending", 3),
    item(),
  ]);

  it("adds a held turn and a break sent back at a tool call, each by what followed", () => {
    const [found] = ownerRuleViolatedItems([heldPutRight, heldUnjudged], now, [], both);
    expect(found).toMatchObject({
      count: 2,
      sentBack: 11,
      putRight: 5,
      brokenAgain: 2,
      notKnown: 4,
      correctionUnchecked: 1,
      atNextCall: {
        sentBack: 9,
        putRight: 4,
        brokenAgain: 2,
        notKnown: 3,
        undelivered: 1,
        ruleEnded: 0,
        covered: 0,
        foundOnlyByLineCheck: 0,
      },
    });
    expect(ownerRuleSendBackSummary(found!)).toBe(
      "sent back 11 (turn end 2, next call 9), put right 5, broken again 2, not known 4, 1 not yet delivered",
    );
  });

  it("counts a hold whose judgment did not finish once: broken again when it confirmed that", () => {
    const again = { ...violation, index: 1, quote: "Again." };
    const other = { ...again, ruleId: "rule_other" };
    const unfinished = (
      violations: (typeof violation)[],
      change: Partial<TurnJudgmentEntry> = {},
    ) =>
      entry({
        ...heldUnjudged,
        afterHold: { status: "unchecked", reason: "check_unfinished", violations },
        ...change,
      });
    const counts = (...entries: TurnJudgmentEntry[]) =>
      ownerRuleViolatedItems(entries, now, [], read([])).find(({ ruleId }) => ruleId === RULE);
    const broken = { sentBack: 1, brokenAgain: 1, notKnown: 0, correctionUnchecked: 0 };
    const unknown = { sentBack: 1, brokenAgain: 0, notKnown: 1, correctionUnchecked: 1 };
    expect(counts(unfinished([again]))).toMatchObject(broken);
    // A break of another rule says nothing of this one.
    expect(counts(unfinished([other]))).toMatchObject(unknown);
    // Held by a later turn (ADR-0753): what that turn wrote after speaks for the hold.
    const heldBy = "turn-holder";
    const earlier = entry({ violations: [violation], held: true, heldBy, heldFor: [RULE] });
    const marked = { ...earlier, afterHold: { status: "judged" as const, violations: [], heldBy } };
    const holder = unfinished([again], { turnKey: heldBy, violations: [], heldFor: [] });
    expect(counts(marked, holder)).toMatchObject(broken);
  });

  it("shows the counts at a tool call as unknown when the records could not be read", () => {
    const [found] = ownerRuleViolatedItems([heldPutRight], now, [], null);
    expect(found).toMatchObject({ sentBack: 1, putRight: 1, atNextCall: null });
    expect(ownerRuleSendBackSummary(found!)).toBe(
      "sent back 1 or more (turn end 1, next call unknown), put right 1, broken again 0, not known 0",
    );
  });

  it("says a rule sent back at a tool call was held only when the hold named it", () => {
    const sent = { ...violation, ruleId: "rule_sent", at: 10 };
    const turn = entry({
      violations: [violation, sent],
      held: true,
      heldFor: [RULE],
      afterHold: { status: "unchecked", reason: "budget", violations: [] },
    });
    for (const records of [read([]), read([], 1), null]) {
      const items = ownerRuleViolatedItems([turn], now, [], records);
      expect(items.find((each) => each.ruleId === "rule_sent")).toMatchObject({
        count: 1,
        sentBack: 0,
        putRight: 0,
        correctionUnchecked: 0,
        heldUnnamed: 0,
      });
      expect(items.find((each) => each.ruleId === RULE)).toMatchObject({
        sentBack: 1,
        correctionUnchecked: 1,
      });
    }
  });

  it("shows a hold that did not record its rules as unknown, never as put right", () => {
    const { heldFor: _heldFor, ...older } = heldPutRight;
    const [found] = ownerRuleViolatedItems([older], now, [], read(delivered("kept", 2)));
    expect(found).toMatchObject({ sentBack: 2, putRight: 2, heldUnnamed: 1 });
    expect(ownerRuleSendBackSummary(found!)).toBe(
      "sent back 2 or more (turn end 0, next call 2), put right 2, broken again 0, not known 0, 1 more held at a turn end, for which rule not recorded",
    );
    // A language rule never holds a turn, so nothing about it is unknown.
    const [counted] = ownerRuleViolatedItems([older], now, [RULE], read([]));
    expect(counted).toMatchObject({ sentBack: 0, heldUnnamed: 0 });
  });

  it("shows a break only the line check found, and never as a confirmed one", () => {
    const [found, ...others] = ownerRuleViolatedItems(
      [entry()],
      now,
      [],
      read([
        item({ source: "line_check", foundAt: hoursAgo(5), quote: "The older." }),
        item({ source: "line_check", foundAt: hoursAgo(1), quote: "The newest." }),
      ]),
    );
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      agentId: "agt_noel",
      count: 0,
      firstAt: hoursAgo(5),
      newestAt: hoursAgo(1),
      newestQuote: "The newest.",
      atNextCall: { undelivered: 2, foundOnlyByLineCheck: 2 },
    });
    expect(found!.instruction).toContain("no turn judgment confirmed");
    expect(found!.instruction).not.toContain("independent checks confirmed");
    expect(ownerRuleSendBackSummary(found!)).toContain("2 found only by the line check");
  });

  it("counts a language rule's breaks at a tool call, and no hold of it", () => {
    const [found] = ownerRuleViolatedItems(
      [{ ...heldPutRight, heldFor: [] }],
      now,
      [RULE],
      read(delivered("broken_again", 2)),
    );
    expect(found).toMatchObject({
      counted: true,
      sentBack: 2,
      putRight: 0,
      brokenAgain: 2,
      correctionUnchecked: 0,
    });
    expect(found!.instruction).toContain("they go back at the session's next tool call");
    expect(ownerRuleSendBackSummary(found!)).toContain("sent back 2 (never held, next call 2)");
  });

  it("leaves a send-back older than a day out", () => {
    const old = read([item({ foundAt: hoursAgo(25) })]);
    expect(ownerRuleViolatedItems([entry()], now, [], old)).toEqual([]);
  });
});

describe("rule_compliance_unchecked names what no agent's item counts (ADR-0945)", () => {
  const unattributed = item({ path: "/unknown.jsonl", foundAt: hoursAgo(4) });

  it("counts the send-backs of no known agent, which make no item of their own", () => {
    const sendBacks = read([unattributed, unattributed, item()]);
    expect(ownerRuleViolatedItems([entry()], now, [], sendBacks)).toHaveLength(1);
    const [found] = ruleComplianceUncheckedItems([entry()], [], now, sendBacks);
    expect(found).toMatchObject({
      unchecked: 0,
      sendBacksUnattributed: 2,
      sendBackRecordsUnreadable: 0,
      sendBacksMayBeCut: false,
      oldestAt: hoursAgo(4),
    });
    expect(found!.instruction).toContain("2 breaks recorded to send back at a tool call name no");
    expect(uncountedSendBackSummary(found!)).toBe(" · 2 sent back for no known agent");
  });

  it("counts session records it could not read, from the day's start", () => {
    const [found] = ruleComplianceUncheckedItems([], [], now, read([], 3));
    expect(found).toMatchObject({ sendBackRecordsUnreadable: 3, oldestAt: dayStart });
    expect(found!.instruction).toContain("3 session send-back records could not be read");
    expect(uncountedSendBackSummary(found!)).toBe(" · 3 send-back records not read");
  });

  it("says when older send-backs may have been dropped", () => {
    const full = read(Array.from({ length: 64 }, () => item()));
    const [found] = ruleComplianceUncheckedItems([entry()], [], now, full);
    expect(found).toMatchObject({ sendBacksMayBeCut: true, oldestAt: dayStart });
    expect(uncountedSendBackSummary(found!)).toBe(" · older send-backs may be missing");
  });

  it("shows every count as unknown when the records could not be read at all", () => {
    const [found] = ruleComplianceUncheckedItems([], [], now, null);
    expect(found).toMatchObject({
      sendBacksUnattributed: null,
      sendBackRecordsUnreadable: null,
      sendBacksMayBeCut: null,
      oldestAt: dayStart,
    });
    expect(found!.instruction).toContain("is unknown");
    expect(uncountedSendBackSummary(found!)).toBe(" · send-back records not read");
  });

  it("shows nothing when every send-back is in an agent's item", () => {
    expect(ruleComplianceUncheckedItems([entry()], [], now, read([item()]))).toEqual([]);
  });
});

describe("readOwnerRuleTurnAttention reads the send-back records (ADR-0945)", () => {
  const roots: string[] = [];
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  beforeEach(async () => {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-send-back-attention-"));
    roots.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
  });
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function repository(): Promise<string> {
    const root = await storeCommandRepository(roots, "# A rule\n");
    await writeTurnJudgments(root, [heldPutRight], { now, waitMs: 1000 });
    return root;
  }
  const sendBack = (root: string) =>
    updateSendBackRecord(
      root,
      { provider: "claude", providerSessionId: "session" },
      () => ({
        record: record(delivered("kept", 2)),
        result: null,
      }),
      { waitMs: 1000 },
    );
  const violated = (items: Awaited<ReturnType<typeof readOwnerRuleTurnAttention>>) =>
    items.find((each) => each.kind === "owner_rule_violated");
  const unchecked = (items: Awaited<ReturnType<typeof readOwnerRuleTurnAttention>>) =>
    items.find((each) => each.kind === "rule_compliance_unchecked");

  it("counts them beside the held turns", async () => {
    const root = await repository();
    await sendBack(root);
    const items = await readOwnerRuleTurnAttention(root, now);
    expect(violated(items)).toMatchObject({ sentBack: 3, atNextCall: { sentBack: 2 } });
    expect(unchecked(items)).toBeUndefined();
  });

  it("keeps the other items and says unknown when they cannot be read", async () => {
    const root = await repository();
    const path = resolve(root, SESSION_RECORDS.sendBacks);
    await writeFile(path, "not a database, and longer than its header is");
    const items = await readOwnerRuleTurnAttention(root, now);
    expect(violated(items)).toMatchObject({ sentBack: 1, atNextCall: null });
    const found = unchecked(items)!;
    expect(found).toMatchObject({ sendBackRecordsUnreadable: null, sendBackStoreUnusable: path });
    // Its damage stops every session's send-backs, so the item says which file and what to do.
    expect(found.instruction).toContain(`send_back_store_unusable: ${path} is not a usable`);
    expect(ownerRuleTurnStep(found).recommendation).toContain(`Restore ${path}, or move it aside`);
    expect(uncountedSendBackSummary(found)).toContain(path);
  });

  it("asks nobody to move the database aside when something else kept it from being read", async () => {
    const root = await repository();
    // A folder in the place of the earlier files: the database itself is well.
    await sendBack(root);
    const folder = resolve(root, SESSION_RECORDS.sendBacks.replace(/-v1\.sqlite$/u, ""));
    await rm(folder, { recursive: true, force: true });
    await writeFile(folder, "no folder");
    const found = unchecked(await readOwnerRuleTurnAttention(root, now))!;
    expect(found).toMatchObject({ sendBackRecordsUnreadable: null, sendBackStoreUnusable: null });
    expect(found.instruction).toContain("could not read the send-back records");
    expect(ownerRuleTurnStep(found).recommendation).toMatch(/^None/u);
  });

  it("names the send-backs of no agent when the judgment record cannot be read", async () => {
    const root = await repository();
    await sendBack(root);
    await mkdir(resolve(root, TURN_JUDGMENT_RECORD_PATH, ".."), { recursive: true });
    await writeFile(resolve(root, TURN_JUDGMENT_RECORD_PATH), "{torn");
    const items = await readOwnerRuleTurnAttention(root, now);
    expect(items.map((each) => each.kind)).toEqual([
      "turn_judgments_unreadable",
      "rule_compliance_unchecked",
    ]);
    expect(unchecked(items)).toMatchObject({ sendBacksUnattributed: 2 });
  });
});

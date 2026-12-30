// ADR-1133: the check of one suspected break in the turn it stands in.
import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  ownerRuleTurnCheckInTurnInstruction,
  ownerRuleTurnCheckInTurnRequest,
  ownerRuleTurnJudgmentInstruction,
  parseOwnerRuleTurnCheckInTurn,
  type OwnerRuleTurnEvidence,
} from "../src/index.js";
import { TURN_CHECK_RECORDS } from "../src/owner-rule-turn-check-work.js";

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const id = (at: number) => `pli_${at.toString(16).padStart(8, "0")}${"0".repeat(16)}`;
const record = (at: number, more: Partial<OpenWork[number]> = {}): OpenWork[number] => ({
  itemId: id(at),
  title: `Work ${at}`,
  doneWhen: "Merged",
  state: "yours",
  ...more,
});

const requestWith = (openWork: OpenWork, messages = ["Looking.", "The build is fixed."]) =>
  ownerRuleTurnCheckInTurnRequest({
    rule: { ruleId: "rule_a", text: "Name what is left." },
    kind: "message",
    text: "The build is fixed.",
    quote: "is fixed",
    asked: "Fix the build and say what is left.",
    evidence: { messages, actions: ["Bash pnpm build"], actionsNotShown: 2, openWork },
  });
const shownWork = (request: ReturnType<typeof requestWith>) =>
  (request as unknown as { untrustedTurn: { openWork: OpenWork } }).untrustedTurn.openWork;

describe("the check of a suspected break in its turn (ADR-1133)", () => {
  it("asks about the rule, the item, and its turn as data", () => {
    const request = requestWith([record(1, { changedAt: "2026-12-01" })]);
    expect(() =>
      assertProviderOutputSchemaForSource(request.responseContract.schema, {
        ...request,
        responseContract: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertProviderPromptAsksNoHashCopy(ownerRuleTurnCheckInTurnInstruction),
    ).not.toThrow();
    expect(request).toMatchObject({
      untrustedRule: "Name what is left.",
      untrustedItem: { kind: "message", text: "The build is fixed.", quote: "is fixed" },
      untrustedTurn: {
        asked: "Fix the build and say what is left.",
        messages: ["Looking.", "The build is fixed."],
        actions: ["Bash pnpm build"],
        actionsNotShown: 2,
        openWork: [record(1)],
      },
    });
    expect(JSON.stringify(request)).not.toContain("changedAt");
  });

  it("reads a rule and the turn's words by the judgment's own lines", () => {
    const judged = new Set(ownerRuleTurnJudgmentInstruction.split("\n"));
    const shared = ownerRuleTurnCheckInTurnInstruction.split("\n").filter((at) => judged.has(at));
    expect(shared).toHaveLength(6);
  });

  it("shows the conversation's newest records and, of any other, those the turn names", () => {
    const here = Array.from({ length: TURN_CHECK_RECORDS + 2 }, (_, at) =>
      record(at, { changedAt: new Date(Date.UTC(2026, 11, 1, 0, at)).toISOString() }),
    );
    const elsewhere = [100, 101].map((at) => record(at, { elsewhere: true }));
    const others = [200, 201].map((at) => record(at, { elsewhere: true, others: true }));
    const shown = shownWork(
      requestWith(
        [...here, ...elsewhere, ...others],
        [`${id(0)} and ${id(100)} hold it.`, `${id(200).slice(0, 12)} too.`],
      ),
    );
    const newest = here.slice(2).toReversed();
    expect(shown.map(({ itemId }) => itemId)).toEqual([
      id(100),
      id(200),
      ...newest.map(({ itemId }) => itemId),
      id(0),
    ]);
  });

  it.each<[string, string | null, string | null, "violation" | "no_violation"]>([
    ["words that break the clause and nothing that keeps it", "is fixed", null, "violation"],
    ["words that break it, and what keeps it", "is fixed", "pli_1", "no_violation"],
    ["no words that break it", null, null, "no_violation"],
    ["only what keeps it", null, "pli_1", "no_violation"],
  ])("decides from %s", (_name, breaks, kept, verdict) => {
    const answer = { schemaVersion: 1, clause: "Name what is left.", breaks, kept, why: "It is." };
    expect(parseOwnerRuleTurnCheckInTurn(answer)).toBe(verdict);
  });

  const answer = { schemaVersion: 1, clause: "c", breaks: "b", kept: null, why: "w" };
  it.each<[string, unknown]>([
    ["nothing", null],
    ["another version", { ...answer, schemaVersion: 2 }],
    ["no clause", { ...answer, clause: undefined }],
    ["a clause without a word", { ...answer, clause: " " }],
    ["a break that is no words", { ...answer, breaks: true }],
    ["an empty break", { ...answer, breaks: "" }],
    ["a blank break", { ...answer, breaks: " \n" }],
    ["an empty keeping", { ...answer, kept: "" }],
    ["no word on what was looked for", { ...answer, kept: undefined }],
  ])("refuses an answer that holds %s", (_name, given) => {
    expect(() => parseOwnerRuleTurnCheckInTurn(given)).toThrow(TypeError);
  });
});

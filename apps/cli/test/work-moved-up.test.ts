import {
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  heldResult,
  OWNER,
  ownerWrote,
  returnWork,
  SEND_BACKS_WITHOUT_A_COMMIT,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { workCallText } from "../src/work-call-text.js";
import { changeAnswer, movedUpTo } from "../src/work-command-text.js";

// pli_dc3a7f4a: a send-back that rule 2 sent up said "Gave back", so its sender took the reviewer
// to have it, while it had gone to the same agent in the parent conversation.
const at = "2026-12-05T06:16:21.000Z";
const party = (agentId: string, workspaceId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});
const eren = party("agt_eren", "wsp_room");
const erenBelow = party("agt_eren", "wsp_below");
const orinBelow = party("agt_orin", "wsp_below");

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

function assign(ledger: WorkLedger, n: number, by: WorkAgent, to: WorkAgent, parentId: string) {
  const itemId = `pli_${n.toString(16).padStart(24, "0")}`;
  const input = { itemId, by, to, parentId, title: `work ${n}`, doneWhen: "done", after: [] };
  return { itemId, ledger: apply(ledger, assignWork(ledger, { ...input, now: at })) };
}

const problem = (ledger: WorkLedger, itemId: string) =>
  apply(
    ledger,
    finishWork(ledger, {
      itemId,
      by: orinBelow,
      turnItemId: itemId,
      result: { commit: null, branch: null, verdict: "problem", messageDigest: null },
      now: at,
    }),
  );

/** Eren below sends Orin's problem back, with no commit, until rule 2 sends it up. */
function sentBackUntilUp() {
  const root = `pli_${"f".repeat(24)}`;
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: eren,
      itemId: root,
      title: "Owner",
      startsTurn: true,
      now: at,
    }),
  );
  const below = assign(ledger, 1, eren, erenBelow, root);
  const review = assign(below.ledger, 2, erenBelow, orinBelow, below.itemId);
  ledger = problem(review.ledger, review.itemId);
  for (let round = 0; round < SEND_BACKS_WITHOUT_A_COMMIT; round += 1) {
    ledger = apply(ledger, returnWork(ledger, { itemId: review.itemId, by: erenBelow }));
    ledger = problem(ledger, review.itemId);
  }
  const again = returnWork(ledger, { itemId: review.itemId, by: erenBelow });
  if (!again.ok) throw new Error(again.code);
  return { itemId: review.itemId, move: again, ledger: foldWorkLedger(again.events, ledger) };
}

describe("a change that rule 2 sends up", () => {
  it("names whom it went to, in which conversation, and why", () => {
    const { itemId, move, ledger } = sentBackUntilUp();
    const to = movedUpTo(move.events, itemId);
    expect(to).toEqual(eren);
    const text = changeAnswer({
      json: false,
      action: "return",
      changed: true,
      record: ledger.records.get(itemId)!,
      accepted: false,
      question: false,
      memoryMiss: null,
      movedUpTo: to,
      heldTarget: null,
      warnings: [],
    });
    expect(text).toContain(`Sent ${itemId} "work 2" one step up to agt_eren in wsp_room`);
    expect(text).toContain("not to agt_orin in wsp_below");
    expect(text).toContain("--commit");
    expect(text).not.toContain("Gave back");
  });

  it("still says Gave back when the worker has it, and names the owner at the top", () => {
    const { itemId, ledger } = sentBackUntilUp();
    const record = ledger.records.get(itemId)!;
    const answer = (movedUp: typeof OWNER | null, json = false) =>
      changeAnswer({
        json,
        action: "return",
        changed: true,
        record,
        accepted: false,
        question: false,
        memoryMiss: null,
        movedUpTo: movedUp,
        heldTarget: null,
        warnings: [],
      });
    expect(answer(null)).toBe(`Gave back ${itemId} "work 2".\n`);
    expect(answer(OWNER)).toContain("one step up to the owner");
    expect(JSON.parse(answer(OWNER, true))).toMatchObject({ movedUpTo: { kind: "owner" } });
    expect(JSON.parse(answer(null, true))).not.toHaveProperty("movedUpTo");
  });
});

// pli_78fbc400: the call told whoever a sent-up result reached that leaving it takes it, and
// `lervo work done` then refused it as not that agent's move.
describe("a result that went up to an agent above", () => {
  it("is offered to that agent truthfully, and that agent may take it", () => {
    const { itemId, ledger } = sentBackUntilUp();
    const record = ledger.records.get(itemId)!;
    expect(record.with).toEqual(eren);
    expect(heldResult(ledger, record, eren)).toBe(true);
    expect(heldResult(ledger, record, orinBelow)).toBe(false);
    const { text } = workCallText({
      ledger,
      record,
      shown: [],
      landed: { landed: NOTHING_LANDED, misses: new Map() },
      message: { from: null, text: "Lervo gives you this work again." },
      nameOf: (who) => (who.kind === "agent" ? `${who.agentId}@${who.workspaceId}` : who.kind),
    });
    expect(text).toContain("This result came up to you: agt_eren@wsp_below, who asked for it");
    expect(text).toContain("leaving it sends it one step up");
    expect(text).not.toContain("by leaving it as this turn ends");
  });
});

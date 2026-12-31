import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  ownerWrote,
  pushedHeadEvents,
  resultsLanded,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { workCallText } from "../src/work-call-text.js";

// ADR-0789: the call that a pushed head's landing sends tells the agent which push reached the
// default branch and how to name it, since no merge command of its turn says so.
const at = "2026-12-08T12:00:00.000Z";
const party = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId: "wsp_room" });
const yuna = party("agt_yuna");
const juno = party("agt_juno");
const root = `pli_${"f".repeat(24)}`;
const itemId = `pli_${"1".padStart(24, "0")}`;
const commit = "a".repeat(40);
const ref = "refs/heads/juno/work";

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

function landedRecord() {
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "Owner",
      startsTurn: true,
      now: at,
    }),
  );
  const input = { itemId, by: yuna, to: juno, parentId: root, title: "Work", doneWhen: "done" };
  ledger = apply(ledger, assignWork(ledger, { ...input, after: [], now: at }));
  const events = pushedHeadEvents(ledger, { agent: juno, itemId, heads: [{ commit, ref }] });
  ledger = foldWorkLedger(events, ledger);
  // The pull request merged through the web interface; Git now holds the head on main.
  ledger = apply(ledger, resultsLanded(ledger, new Set([commit]), { now: at }));
  const record = ledger.records.get(itemId);
  if (record === undefined) throw new Error("no record");
  return { ledger, record };
}

const call = (ledger: WorkLedger, record: Parameters<typeof workCallText>[0]["record"]) =>
  workCallText({
    ledger,
    record,
    shown: [],
    landed: { landed: NOTHING_LANDED, misses: new Map() },
    message: { from: null, text: "Your work landed." },
    nameOf: (who) => (who.kind === "agent" ? who.agentId : who.kind),
  }).text;

describe("the call a pushed head's landing sends (ADR-0789)", () => {
  it("names the push on the default branch and the done command with its commit", () => {
    const { ledger, record } = landedRecord();
    const text = call(ledger, record);
    expect(text).toContain(`Your push of ${ref} at ${commit} is on the default branch now`);
    expect(text).toContain(`\`lervo work done ${itemId} --commit ${commit} --branch main`);
  });

  it("says nothing of the push on a later call of the same record", () => {
    const { ledger, record } = landedRecord();
    const text = call(ledger, { ...record, revision: record.revision + 1 });
    expect(text).not.toContain("is on the default branch now");
  });
});

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  endWorkTurn,
  foldWorkLedger,
  ownerWrote,
  type WorkAgent,
  type WorkHold,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { changeAnswer } from "../src/work-command-text.js";
import { heldTarget, heldTargetText } from "../src/work-held-target.js";

// pli_c052de13: Yuna handed work to Sena, whose session a usage limit held; `assign` said only
// "Assigned", so nobody knew the call would wait 15 hours.
const now = "2026-12-06T01:08:34.000Z";
const reset = "2026-12-06T16:00:00.000Z";
const party = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId: "wsp_room" });
const yuna = party("agt_yuna");
const sena = party("agt_sena");

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Sena's turn met the limit; then Yuna gives Sena new work. */
function handedToHeld() {
  const root = `pli_${"1".repeat(24)}`;
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "Owner",
      startsTurn: true,
      now,
    }),
  );
  const give = (n: number) => {
    const itemId = `pli_${n.toString(16).padStart(24, "0")}`;
    const input = {
      itemId,
      by: yuna,
      to: sena,
      parentId: root,
      title: `work ${n}`,
      doneWhen: "done",
    };
    ledger = apply(ledger, assignWork(ledger, { ...input, after: [], now }));
    return itemId;
  };
  const first = give(2);
  ledger = apply(
    ledger,
    endWorkTurn(ledger, {
      agent: sena,
      itemId: first,
      shown: [],
      ending: { kind: "limited", until: reset },
      changedFiles: false,
    }),
  );
  const next = give(3);
  return { ledger, record: ledger.records.get(next)! };
}

describe("a change that leaves a record with a held agent", () => {
  it.each([
    [
      "limited",
      reset,
      `by its provider's usage limit`,
      `${reset}, or until one of its turns answers normally`,
    ],
    ["limited", null, `by its provider's usage limit`, "one of its turns answers normally"],
    ["stopped", null, "by the owner's stop", "the owner writes there"],
    [
      "gone",
      null,
      "because its conversation was removed or it was retired",
      "the owner writes there",
    ],
  ] as const)("says why a %s agent is held until %s", (reason, until, why, end) => {
    const hold = { ...sena, reason, until, since: now } as unknown as WorkHold;
    expect(heldTargetText(hold)).toBe(
      `agt_sena in wsp_room is held ${why}: the record is with it, but its call waits until ${end}.\n`,
    );
  });

  it("names the hold, why, and until when the call waits", () => {
    const { ledger, record } = handedToHeld();
    const hold = heldTarget(ledger, record, yuna.agentId, now);
    expect(hold).toMatchObject({ agentId: "agt_sena", reason: "limited", until: reset });
    const answer = (json: boolean) =>
      changeAnswer({
        json,
        action: "assign",
        changed: true,
        record,
        accepted: false,
        question: false,
        memoryMiss: null,
        movedUpTo: null,
        heldTarget: hold,
        warnings: [],
      });
    expect(answer(false)).toBe(`Assigned ${record.itemId} "work 3".\n${heldTargetText(hold!)}`);
    expect(answer(false)).toContain("held by its provider's usage limit");
    expect(answer(false)).toContain(`until ${reset}, or until one of its turns answers normally`);
    expect(JSON.parse(answer(true))).toMatchObject({ heldTarget: { reason: "limited" } });
  });

  it("says nothing once the reset passed, or for the caller's own hold", () => {
    const { ledger, record } = handedToHeld();
    expect(heldTarget(ledger, record, yuna.agentId, "2026-12-06T16:00:01.000Z")).toBeNull();
    expect(heldTarget(ledger, record, sena.agentId, now)).toBeNull();
  });
});

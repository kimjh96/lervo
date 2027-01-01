import {
  askWork,
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  ownerWrote,
  returnWork,
  SEND_BACKS_WITHOUT_A_COMMIT,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { roomGuide, roomGuideText } from "../src/room-guide.js";
import { workCallText } from "../src/work-call-text.js";
import { refusalText } from "../src/work-command-text.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";
import { expectGuidedReturnsNameTheirWork } from "./guided-return-fixture.js";

useSessionFixture();

const at = "2026-12-24T00:00:00.000Z";
const party = (agentId: string, workspaceId = "wsp_room"): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId,
});
const yuna = party("agt_yuna");
const below = party("agt_yuna", "wsp_below");
const juno = party("agt_juno", "wsp_below");
const itemId = `pli_${"2".padStart(24, "0")}`;

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Work Yuna gave Juno in a conversation below the one the owner wrote to. */
function given(): WorkLedger {
  const root = `pli_${"f".repeat(24)}`;
  const parent = `pli_${"1".padStart(24, "0")}`;
  const work = { title: "Work", doneWhen: "done", after: [], now: at };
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
  ledger = apply(
    ledger,
    assignWork(ledger, { ...work, itemId: parent, by: yuna, to: below, parentId: root }),
  );
  return apply(
    ledger,
    assignWork(ledger, { ...work, itemId, by: below, to: juno, parentId: parent }),
  );
}

const finished = (ledger: WorkLedger) =>
  apply(
    ledger,
    finishWork(ledger, {
      itemId,
      by: juno,
      turnItemId: itemId,
      result: { commit: null, branch: null, verdict: "problem", messageDigest: null },
      now: at,
    }),
  );

/** The result came back until rule 2 sent it one step up. */
function sentUp(): WorkLedger {
  let ledger = finished(given());
  for (let round = 0; round < SEND_BACKS_WITHOUT_A_COMMIT; round += 1)
    ledger = finished(apply(ledger, returnWork(ledger, { itemId, by: below })));
  return apply(ledger, returnWork(ledger, { itemId, by: below }));
}

const call = (ledger: WorkLedger) =>
  workCallText({
    ledger,
    record: ledger.records.get(itemId)!,
    shown: [],
    landed: { landed: NOTHING_LANDED, misses: new Map() },
    message: { from: null, text: "Lervo gives you this work." },
    nameOf: (who) => (who.kind === "agent" ? who.agentId : who.kind),
  }).text;

// pli_928069bd: `return` and `drop` never act on the turn's own work, so a text that shows one
// without its record sends the agent into a refusal.
describe("the return a call shows", () => {
  it.each([
    ["a result", "yours to take or to send back", () => finished(given()), "--reason <text>"],
    ["a result that came up", "This result came up to you", sentUp, "--reason <text>"],
    [
      "a question",
      "asks you",
      () => {
        const ledger = given();
        return apply(ledger, askWork(ledger, { itemId, by: juno }));
      },
      "--answer <text>",
    ],
  ])("names the record of %s", async (_what, says, ledger, option) => {
    const { root, juno: agentId } = await repository(22);
    const text = call(ledger());
    expect(text).toContain(says);
    expect(text).toContain(`\`lervo work return ${itemId} ${option}\``);
    await expectGuidedReturnsNameTheirWork(text, root, agentId);
  });
});

describe("the return and drop a standing text shows", () => {
  it("takes the record's ID in the room guide and in a refusal", async () => {
    const { root, juno: agentId } = await repository(22);
    const guide = await roomGuide({
      repositoryRoot: undefined,
      projectId: "prj_1",
      agentId,
      provider: undefined,
      readOnly: false,
    });
    for (const text of [roomGuideText(guide), refusalText("work_open_elsewhere", [])])
      await expectGuidedReturnsNameTheirWork(text, root, agentId);
  });
});

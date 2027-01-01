// ADR-0879: what was said on a conversation's open work is kept before its worktrees go, so the
// calls that follow the move carry it, also from a core that started again.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  askOwner,
  assignWork,
  continueParty,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  retireParty,
  returnWork,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import type { RoomContext } from "../src/room-delivery.js";
import type { ReadSessionTranscript } from "../src/room-session-transcript.js";
import { keepAnswerWords, questionEnded, questionEndedText } from "../src/work-answer-words.js";
import { CallTexts } from "../src/work-call-made.js";
import { keepClosedWords } from "../src/work-closed-words.js";
import { LookContexts } from "../src/work-look-contexts.js";
import { TurnWords } from "../src/work-room-words.js";
import { readWorkWords, workWordsDirectory } from "../src/work-words-store.js";

const ASKED_AT = "2026-12-22T01:00:00.000Z";
const MOVED_AT = "2026-12-22T02:00:00.000Z";
const ANSWERED_AT = "2026-12-22T03:00:00.000Z";
const LATER_AT = "2026-12-22T04:00:00.000Z";
const LAST_AT = "2026-12-22T05:00:00.000Z";
const WORK = `pli_${"a".repeat(24)}`;
const NAME_QUESTION = `pli_${"c".repeat(24)}`;
const WAITING_WORK = `pli_${"d".repeat(24)}`;
const QUESTION = `pli_${"b".repeat(24)}`;
const ASKING = "Should the parser take A or B? A keeps old files readable.";
const agent = (name: string, workspaceId: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId,
});
const eren = agent("eren", "wsp_above");
const erenBelow = agent("eren", "wsp_below");
const yuna = agent("yuna", "wsp_above");
const noel = agent("noel", "wsp_above");
const noelBelow = agent("noel", "wsp_below");

const context: RoomContext = {
  workspaceId: "wsp_above",
  projectId: "prj_one",
  repositoryRoot: "/repo",
  provider: "claude",
  agentId: "agt_yuna",
  leadAgentId: "agt_yuna",
  team: ["yuna", "noel"].map((name) => ({
    agentId: `agt_${name}`,
    displayName: name === "yuna" ? "Yuna" : "Noel",
    roleName: "Engineer",
  })) as unknown as RoomContext["team"],
  sessions: new Map([
    ["agt_yuna", "session-yuna"],
    ["agt_noel", "session-noel"],
  ]),
};
const launch = (sessionId: string, preparedAt: string): HostedLaunchRecord =>
  ({
    workspaceId: "wsp_below",
    sessionId,
    branch: "lervo/parser-abcdef",
    preparedAt,
    agentId: "agt_noel",
  }) as unknown as HostedLaunchRecord;

let directory: string;
let state: string;
let environment: NodeJS.ProcessEnv;
beforeEach(async () => {
  state = await mkdtemp(join(tmpdir(), "lervo-closed-words-"));
  environment = { LERVO_USER_STATE_DIRECTORY: state };
  directory = workWordsDirectory(environment);
});
afterEach(async () => {
  await rm(state, { recursive: true, force: true });
});

const apply = (ledger: WorkLedger, move: WorkMove, at: string): WorkLedger => {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(
    move.events.map((event) => ({ ...event, occurredAt: at })),
    ledger,
  );
};

/** Noel's work in the conversation below, with its question for the owner. */
function asked(): WorkLedger {
  const given = apply(
    EMPTY_WORK_LEDGER,
    assignWork(EMPTY_WORK_LEDGER, {
      itemId: WORK,
      by: yuna,
      to: noelBelow,
      parentId: null,
      title: "Write the parser",
      doneWhen: "it is written",
      after: [],
      now: ASKED_AT,
    }),
    ASKED_AT,
  );
  return apply(
    given,
    askOwner(given, {
      itemId: WORK,
      questionId: QUESTION,
      by: noelBelow,
      title: "A or B?",
      doneWhen: null,
      now: ASKED_AT,
    }),
    ASKED_AT,
  );
}

const says: ReadSessionTranscript = async (sessionId, sinceMs) =>
  (async function* () {
    if (sessionId === "session-below")
      yield {
        content: { kind: "agent_message" as const, text: ASKING },
        createdAtMs: sinceMs + 1,
        endsTurn: true as const,
      };
  })() as never;
const gone: ReadSessionTranscript = async () => null;

const keep = (ledger: WorkLedger, transcript: ReadSessionTranscript) =>
  keepClosedWords(ledger, [...ledger.records.values()], {
    title: "Parser work",
    launches: [
      launch("session-before", "2026-12-21T00:00:00.000Z"),
      launch("session-below", "2026-12-22T00:30:00.000Z"),
      launch("session-later", "2026-12-22T01:30:00.000Z"),
    ],
    team: context.team,
    transcript,
    directory,
  });

const moved = (ledger: WorkLedger) =>
  apply(ledger, continueParty(ledger, { party: noelBelow, to: noel }), MOVED_AT);

/** The call as a core that just started says it: nothing in memory, and no transcript to read. */
async function callText(ledger: WorkLedger, itemId: string, to: WorkAgent): Promise<string> {
  const texts = new CallTexts(
    {
      runs: () => false,
      reasons: (id) => readWorkWords(id, directory),
      lastMessage: async () => null,
      landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
    },
    new TurnWords(),
  );
  const made = await texts.of({
    root: "/repo",
    ledger,
    call: { itemId, agent: to } as never,
    context,
    opening: null,
    sessions: [],
    contexts: new LookContexts(async (id) => (id === "wsp_above" ? context : null)),
  });
  if ("writing" in made) throw new Error("still writing");
  return made.text;
}

/** The delegate's answer, kept as `lervo work return --answer` keeps it, then written. */
async function answered(
  ledger: WorkLedger,
  { itemId = QUESTION, answer = "Take A.", at = ANSWERED_AT } = {},
): Promise<WorkLedger> {
  const move = returnWork(ledger, { itemId, by: yuna, ownerDelegate: true });
  if (!move.ok) throw new Error(move.code);
  expect(await keepAnswerWords(answer, { move, by: yuna, at }, environment)).toBe("");
  return apply(ledger, move, at);
}

/** Another question of the same work for the owner. */
const asksName = (ledger: WorkLedger, by: WorkAgent, at: string): WorkLedger =>
  apply(
    ledger,
    askOwner(ledger, {
      itemId: WORK,
      questionId: NAME_QUESTION,
      by,
      title: "Which name?",
      doneWhen: null,
      now: at,
    }),
    at,
  );

/** The call of the record at its revision reached its session. */
const delivered = (ledger: WorkLedger, itemId: string): WorkLedger =>
  foldWorkLedger(
    [
      {
        type: "plan.work.called",
        payload: { itemId, revision: ledger.records.get(itemId)!.revision },
      } as WorkLedgerEvent,
    ],
    ledger,
  );

describe("what was said before a conversation closed (ADR-0879)", () => {
  it("reaches the delegate with the moved question, from the agent that asked", async () => {
    const before = asked();
    await keep(before, says);
    const text = await callText(moved(before), QUESTION, yuna);
    expect(text).toContain(`From Noel (Engineer):\n${ASKING}`);
    expect(text).toContain("Sent from conversation wsp_below.");
    expect(text).not.toContain("Lervo gives you this work again.");
  });

  it("reaches the agent above with the answer: the question, its words, and where it was asked", async () => {
    const before = asked();
    await keep(before, says);
    const ledger = await answered(moved(before));
    const text = await callText(ledger, WORK, noel);
    expect(text).toContain(
      `Noel asked ${QUESTION} "A or B?" in conversation wsp_below ("Parser work", branch lervo/parser-abcdef), which has closed:\n${ASKING}`,
    );
    expect(text).toContain("Answer from Yuna:\nTake A.\n");
    expect(text.split("Take A.")).toHaveLength(2);
  });

  it("is read with the answer on the record too, before any call", async () => {
    const before = asked();
    await keep(before, says);
    const ledger = await answered(moved(before));
    const ended = await questionEnded(ledger, { itemId: WORK }, directory);
    expect(questionEndedText(ended!)).toContain("Take A.");
    expect(questionEndedText(ended!)).toContain(ASKING);
    expect(questionEndedText(ended!)).toContain("wsp_below");
  });

  it("stays as first kept when the close is tried again without a transcript", async () => {
    const before = asked();
    await keep(before, says);
    await keep(before, gone);
    expect(await readWorkWords(QUESTION, directory)).toMatchObject([{ text: ASKING }]);
  });

  it("says so when no transcript could be read", async () => {
    const before = asked();
    await keep(before, gone);
    expect(await callText(moved(before), QUESTION, yuna)).toContain(
      "Lervo could not read what was said here before the conversation closed.",
    );
  });

  it("no longer speaks for a question once its record changed for another reason", async () => {
    const before = asked();
    await keep(before, says);
    const ledger = await answered(moved(before));
    const later = asksName(ledger, noel, LATER_AT);
    expect(await callText(later, NAME_QUESTION, yuna)).not.toContain(ASKING);
  });

  it("goes with the call its answer makes, and with no later one", async () => {
    const before = asked();
    await keep(before, says);
    const first = await answered(moved(before));
    expect(await callText(first, WORK, noel)).toContain(ASKING);
    const again = asksName(delivered(first, WORK), noel, LATER_AT);
    const second = await answered(again, {
      itemId: NAME_QUESTION,
      answer: "Name it Parser2.",
      at: LAST_AT,
    });
    const text = await callText(second, WORK, noel);
    expect(text).toContain("Name it Parser2.");
    expect(text).not.toContain(ASKING);
    expect(text).not.toContain("Take A.");
  });

  it("goes with each of two answers no call has given yet, one asked after the other", async () => {
    const before = asked();
    await keep(before, says);
    const first = await answered(moved(before));
    const second = await answered(asksName(first, noel, LATER_AT), {
      itemId: NAME_QUESTION,
      answer: "Name it Parser2.",
      at: LAST_AT,
    });
    const text = await callText(second, WORK, noel);
    expect(text).toContain(`To ${QUESTION} "A or B?":\nTake A.`);
    expect(text).toContain(ASKING);
    expect(text).toContain(`To ${NAME_QUESTION} "Which name?":\nName it Parser2.`);
  });

  it("goes with both answers when both questions were open at once", async () => {
    const before = asksName(asked(), noelBelow, ASKED_AT);
    await keep(before, says);
    const first = await answered(moved(before));
    const both = await answered(first, {
      itemId: NAME_QUESTION,
      answer: "Name it Parser2.",
      at: LATER_AT,
    });
    const text = await callText(both, WORK, noel);
    expect(text).toContain(`To ${QUESTION} "A or B?":\nTake A.`);
    expect(text).toContain(`To ${NAME_QUESTION} "Which name?":\nName it Parser2.`);
    expect(text).toContain(`Noel asked ${QUESTION}`);
    expect(text).toContain(`Noel asked ${NAME_QUESTION}`);
  });

  it("names the question for an agent that waited for another agent's question", async () => {
    const before = asked();
    const waiting = apply(
      before,
      assignWork(before, {
        itemId: WAITING_WORK,
        by: yuna,
        to: eren,
        parentId: null,
        title: "Ship the parser",
        doneWhen: "it is shipped",
        after: [QUESTION],
        now: ASKED_AT,
      }),
      ASKED_AT,
    );
    const ledger = await answered(waiting);
    expect(await callText(ledger, WAITING_WORK, eren)).toContain(
      `Answer from Yuna:\nTo ${QUESTION} "A or B?":\nTake A.`,
    );
    const asker = await callText(ledger, WORK, noelBelow);
    expect(asker).toContain("Answer from Yuna:\nTake A.");
    expect(asker).not.toContain(`To ${QUESTION}`);
  });

  it("is not said again when Lervo moves work that went on after the first move", async () => {
    const given = apply(
      EMPTY_WORK_LEDGER,
      assignWork(EMPTY_WORK_LEDGER, {
        itemId: WORK,
        by: noelBelow,
        to: erenBelow,
        parentId: null,
        title: "Write the parser",
        doneWhen: "it is written",
        after: [],
        now: ASKED_AT,
      }),
      ASKED_AT,
    );
    await keep(given, says);
    const above = apply(
      moved(given),
      continueParty(moved(given), { party: erenBelow, to: eren }),
      MOVED_AT,
    );
    expect(await callText(above, WORK, eren)).toContain(ASKING);
    const wentOn = await answered(asksName(above, eren, ANSWERED_AT), {
      itemId: NAME_QUESTION,
      answer: "Name it Parser2.",
      at: LATER_AT,
    });
    const left = apply(wentOn, retireParty(wentOn, { party: eren, lead: yuna }), LAST_AT);
    expect(left.causes.get(WORK)).toBe("gone");
    expect(await callText(left, WORK, noel)).not.toContain(ASKING);
  });

  it("still speaks for a question whose conversation above closed too", async () => {
    const before = asked();
    await keep(before, says);
    const once = moved(before);
    await keep(once, gone);
    const top = agent("noel", "wsp_top");
    const twice = apply(once, continueParty(once, { party: noel, to: top }), ANSWERED_AT);
    expect(await callText(twice, QUESTION, yuna)).toContain(ASKING);
  });
});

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
  returnWork,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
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
import { readWorkWords } from "../src/work-words-store.js";

const ASKED_AT = "2026-12-22T01:00:00.000Z";
const MOVED_AT = "2026-12-22T02:00:00.000Z";
const ANSWERED_AT = "2026-12-22T03:00:00.000Z";
const WORK = `pli_${"a".repeat(24)}`;
const QUESTION = `pli_${"b".repeat(24)}`;
const ASKING = "Should the parser take A or B? A keeps old files readable.";
const agent = (name: string, workspaceId: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId,
});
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
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-closed-words-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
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
      landed: async () => ({ landed: new Map(), misses: new Map() }),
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
async function answered(ledger: WorkLedger): Promise<WorkLedger> {
  const move = returnWork(ledger, { itemId: QUESTION, by: yuna, ownerDelegate: true });
  if (!move.ok) throw new Error(move.code);
  await keepAnswerWords("Take A.", { ledger, move, by: yuna } as never, {
    LERVO_USER_STATE_DIRECTORY: directory,
  });
  return apply(ledger, move, ANSWERED_AT);
}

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
  });

  it("is read with the answer on the record too, before any call", async () => {
    const before = asked();
    await keep(before, says);
    const ledger = await answered(moved(before));
    const ended = await questionEnded(ledger, { itemId: WORK }, directory);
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
    const later = apply(
      ledger,
      askOwner(ledger, {
        itemId: WORK,
        questionId: `pli_${"c".repeat(24)}`,
        by: noel,
        title: "Which name?",
        doneWhen: null,
        now: "2026-12-22T04:00:00.000Z",
      }),
      "2026-12-22T04:00:00.000Z",
    );
    expect(await callText(later, `pli_${"c".repeat(24)}`, yuna)).not.toContain(ASKING);
  });
});

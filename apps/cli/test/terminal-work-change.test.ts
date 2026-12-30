import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  askWork,
  assignWork,
  dropWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  handWork,
  ownerStopped,
  ownerWrote,
  returnWork,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { readHookDeliveryMisses } from "../src/hook-delivery-misses.js";
import { withPrivateFileLock } from "../src/private-file-lock.js";
import { watchAbandonedTerminalWork } from "../src/terminal-abandoned-work.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { OutgrownCommands } from "../src/outgrown-commands.js";
import { answerLimit } from "../src/terminal-knowledge-reading.js";
import { keepAnswerWords } from "../src/work-answer-words.js";
import { workChangeBeforeTool } from "../src/terminal-work-change.js";
import { workChangeOf } from "../src/terminal-work-own.js";
import { workToldPath } from "../src/terminal-work-told.js";
import { WorkOffers, workOffersDirectory } from "../src/work-turn-offers.js";
import { clockOfTheTest, limitedTo } from "./hook-delivery-fixture.js";
import { storeRepository } from "./knowledge-store-fixture.js";

const now = "2026-12-03T04:00:00.000Z";
const room = `wsp_${"e".repeat(24)}`;
const yuna = { kind: "agent", agentId: `agt_${"a".repeat(24)}`, workspaceId: room } as const;
const haru = { kind: "agent", agentId: `agt_${"b".repeat(24)}`, workspaceId: room } as const;
const juno = { kind: "agent", agentId: `agt_${"c".repeat(24)}`, workspaceId: room } as const;
const eren = { kind: "agent", agentId: `agt_${"8".repeat(24)}`, workspaceId: room } as const;
const mira = { kind: "agent", agentId: `agt_${"9".repeat(24)}`, workspaceId: room } as const;
const SESSION = "session-of-haru";
const root = "pli_000000000000000000000001";
const work = "pli_000000000000000000000002";
const below = "pli_000000000000000000000003";
const part = "pli_000000000000000000000004";
const session = providerSessionDigest("claude", SESSION);

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Yuna gave Haru work, and Haru's session took the call for it. */
function haruWorks(): WorkLedger {
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "The owner's message",
      startsTurn: true,
      now,
    }),
  );
  ledger = apply(
    ledger,
    assignWork(ledger, {
      itemId: work,
      by: yuna,
      to: haru,
      parentId: root,
      title: "Merge the branch",
      doneWhen: "It is merged",
      after: [],
      now,
    }),
  );
  return foldWorkLedger(
    [
      {
        type: "plan.work.called",
        payload: { itemId: work, revision: 1, providerSessionDigest: session },
      },
    ],
    ledger,
  );
}

/** One agent gives another a part of a record. */
function given(
  ledger: WorkLedger,
  itemId: string,
  by: WorkAgent,
  to: WorkAgent,
  parentId: string,
): WorkLedger {
  const words = { title: "A part", doneWhen: "It is done", after: [], now };
  return apply(ledger, assignWork(ledger, { itemId, by, to, parentId, ...words }));
}

/** The session's turn is for the record as it stands. */
function calledFor(ledger: WorkLedger, itemId: string): WorkLedger {
  const { revision } = ledger.records.get(itemId)!;
  const payload = { itemId, revision, providerSessionDigest: session };
  return foldWorkLedger([{ type: "plan.work.called", payload }], ledger);
}

/** The record's worker gives its result. */
function resultBy(ledger: WorkLedger, by: WorkAgent, itemId = work): WorkLedger {
  const result = { commit: "b".repeat(40), branch: null, verdict: null, messageDigest: null };
  return apply(ledger, finishWork(ledger, { itemId, by, turnItemId: itemId, result, now }));
}

describe("a running worker told its work changed (ADR-0700)", () => {
  // pli_5e788ca3: read at the next tool call, the new worker's result must not hide who handed it.
  it("says who handed the turn's work on, and to whom, also after the new worker's result", () => {
    const ledger = haruWorks();
    const handed = apply(ledger, handWork(ledger, { itemId: work, by: yuna, to: juno }));
    const said = `${yuna.agentId} handed it to ${juno.agentId}; leave it to them.`;
    expect(workChangeOf(handed, session, haru)?.text).toContain(said);
    const after = workChangeOf(resultBy(handed, juno), session, haru);
    expect(after?.text).toContain(said);
    // Told by the hand-over's own revision, so the new worker's result does not say it again.
    expect(after?.revision).toBe(handed.records.get(work)!.revision);
  });

  // Nari on #3127: each of these left the turn's conversation without a word.
  it("says that the turn's work went to another conversation of the same agent", () => {
    const ledger = haruWorks();
    const elsewhere = { ...haru, workspaceId: `wsp_${"f".repeat(24)}` } as const;
    const handed = apply(ledger, handWork(ledger, { itemId: work, by: yuna, to: elsewhere }));
    const said = `${yuna.agentId} handed it to your conversation ${elsewhere.workspaceId}; leave it to that one.`;
    expect(workChangeOf(handed, session, haru)?.text).toContain(said);
    // That conversation has the work: a turn for it there hears of no hand-over.
    expect(workChangeOf(calledFor(handed, work), session, elsewhere)).toBeNull();
  });

  it("says that a question the turn answers is no longer asked of it", () => {
    let ledger = given(haruWorks(), below, haru, juno, work);
    ledger = given(ledger, part, juno, eren, below);
    ledger = apply(ledger, askWork(ledger, { itemId: part, by: eren, to: haru }));
    ledger = calledFor(ledger, part);
    expect(workChangeOf(ledger, session, haru)).toBeNull();
    const move = handWork(ledger, { itemId: part, by: juno, to: mira, changedFiles: true });
    expect(workChangeOf(apply(ledger, move), session, haru)?.text).toContain(
      `it is with ${mira.agentId} now; nothing more is asked of you here.`,
    );
    // Haru's own answer ends its part too: the turn knows, whatever comes after it.
    const answered = apply(ledger, returnWork(ledger, { itemId: part, by: haru }));
    expect(workChangeOf(answered, session, haru)).toBeNull();
    expect(workChangeOf(resultBy(answered, eren, part), session, haru)).toBeNull();
  });

  it("reads the last part the conversation lost, not an earlier one", () => {
    // Haru hands a step of its own to Juno, and stays the one its result is for.
    let ledger = given(haruWorks(), below, haru, haru, work);
    ledger = apply(ledger, handWork(ledger, { itemId: below, by: haru, to: juno }));
    ledger = calledFor(resultBy(ledger, juno, below), below);
    const move = handWork(ledger, { itemId: work, by: yuna, to: eren });
    expect(workChangeOf(apply(ledger, move), session, haru)?.text).toContain(
      `its result is for ${eren.agentId} now`,
    );
  });

  it("says whose a result is once the work above it was handed on", () => {
    let ledger = given(haruWorks(), below, haru, juno, work);
    ledger = calledFor(resultBy(ledger, juno, below), below);
    const move = handWork(ledger, { itemId: work, by: yuna, to: eren });
    expect(workChangeOf(apply(ledger, move), session, haru)?.text).toContain(
      `its result is for ${eren.agentId} now; nothing more is asked of you here.`,
    );
  });

  it("says what somebody else did to the record the turn is for", () => {
    const ledger = haruWorks();
    expect(workChangeOf(ledger, session, haru)).toBeNull();
    const dropped = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(workChangeOf(dropped, session, haru)).toEqual({
      itemId: work,
      revision: 2,
      text: `Lervo work changed while you work on it:\n- pli_000000000000000000000002 "Merge the branch": ${yuna.agentId} dropped it; stop working on it.`,
    });
    const aside = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: true }));
    expect(workChangeOf(aside, session, haru)?.text).toContain(
      `${yuna.agentId} put it aside; stop working on it until it comes back.`,
    );
    const stopped = apply(ledger, ownerStopped(ledger, haru));
    expect(workChangeOf(stopped, session, haru)?.text).toContain(
      "the owner stopped it; start nothing more for it.",
    );
  });

  // pli_9659098b (Bora on #1167): Haru may give the result from another conversation; the session
  // whose turn is for the work hears that it is done, named as Haru's own, not as somebody else's.
  it("says that the agent's other session gave the result", () => {
    const ledger = haruWorks();
    const elsewhere = { ...haru, workspaceId: `wsp_${"f".repeat(24)}` } as const;
    const result = { commit: "a".repeat(40), branch: null, verdict: null, messageDigest: null };
    const move = finishWork(ledger, { itemId: work, by: elsewhere, turnItemId: null, result, now });
    expect(workChangeOf(apply(ledger, move), session, haru)?.text).toContain(
      `you gave its result from ${elsewhere.workspaceId}; stop working on it.`,
    );
  });

  // pli_d1c21572: the turn that asked reads the answer with its words, not as plain work.
  it("says the answer to the agent's question with its words", () => {
    const ledger = haruWorks();
    const asked = apply(ledger, askWork(ledger, { itemId: work, by: haru, to: yuna }));
    const answered = apply(asked, returnWork(asked, { itemId: work, by: yuna }));
    const words = new Map([[work, "Merge after #1494.\nThen tag it."]]);
    expect(workChangeOf(answered, session, haru, words)?.text).toBe(
      `Lervo work changed while you work on it:\n- ${work} "Merge the branch": ${yuna.agentId} answered your question:\n  Merge after #1494.\n  Then tag it.`,
    );
    expect(workChangeOf(answered, session, haru)?.text).toContain(
      `${yuna.agentId} answered your question; its words were not kept on this host`,
    );
  });

  it("says nothing of the agent's own change, nor of one that leaves the work with it", () => {
    const ledger = haruWorks();
    // Haru hands it on itself: the turn knows.
    const handed = apply(ledger, handWork(ledger, { itemId: work, by: haru, to: juno }));
    expect(workChangeOf(handed, session, haru)).toBeNull();
    // Nor is the new worker's result a hand-over by somebody else.
    expect(workChangeOf(resultBy(handed, juno), session, haru)).toBeNull();
    // Haru asks Yuna: the turn knows; only Yuna's answer is said (pli_d1c21572).
    const asked = apply(ledger, askWork(ledger, { itemId: work, by: haru, to: yuna }));
    expect(workChangeOf(asked, session, haru)).toBeNull();
    // Another session's call says nothing to this one.
    const dropped = apply(ledger, dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(workChangeOf(dropped, providerSessionDigest("claude", "other"), haru)).toBeNull();
  });
});

/** The project's store, writing work records as the upgraded repository does. */
async function openWritable(root: string): Promise<ProjectStorage> {
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  return {
    manifest,
    paths,
    writableEventSchemaVersion: 22,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => void events.close(),
  } as ProjectStorage;
}

describe("the pre-tool hook's line of changed work", () => {
  const directories: string[] = [];
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  async function change(checkout: string, decide: Parameters<typeof moveWork>[1]) {
    const storage = await openWritable(checkout);
    try {
      const move = moveWork(storage, decide, { now });
      if (!move.ok) throw new Error(move.code);
      return move;
    } finally {
      await storage.close();
    }
  }

  /** Haru's session runs the turn for the work Yuna gave it; each tool call runs its hook. */
  async function haruRunning(preparedAt = now) {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-work-change-state-"));
    directories.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
    const checkout = await storeRepository(directories);
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: room,
      sessionId: SESSION,
      provider: "claude",
      projectId: "prj_store_fixture",
      branch: "main",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt,
      agentId: haru.agentId,
    });
    await change(checkout, (ledger) =>
      ownerWrote(ledger, {
        agent: yuna,
        itemId: root,
        title: "The owner's message",
        startsTurn: true,
        now,
      }),
    );
    await change(checkout, (ledger) =>
      assignWork(ledger, {
        itemId: work,
        by: yuna,
        to: haru,
        parentId: root,
        title: "Merge the branch",
        doneWhen: "It is merged",
        after: [],
        now,
      }),
    );
    const storage = await openWritable(checkout);
    try {
      recordWorkCalled(
        storage,
        { itemId: work, revision: 1 },
        { now, providerSessionDigest: session },
      );
    } finally {
      await storage.close();
    }
    /** Haru's next tool call, or its subagent's when one is named. */
    const toolCall = async (subagentId?: string, workingDirectory = checkout) => {
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: SESSION,
          toolName: "Bash",
          toolInput: { command: "ls" },
          toolUseId: null,
          workingDirectory,
          ...(subagentId === undefined ? {} : { subagentId }),
        },
        "claude",
        { cwd: workingDirectory, stdout: (line) => out.push(line) },
        new Date(now),
      );
      return out.join("");
    };
    return { checkout, toolCall };
  }

  /** How often, by cause, the hook could not finish telling a change of work. */
  const missesIn = async (checkout: string) =>
    ((await readHookDeliveryMisses(checkout))?.misses ?? [])
      .filter(({ delivery }) => delivery === "work_change")
      .map(({ cause, count }) => [cause, count]);

  it("names the record somebody dropped at the next tool call, once", async () => {
    const { checkout, toolCall } = await haruRunning();
    const line = `${work} \\"Merge the branch\\": ${yuna.agentId} dropped it; stop working on it.`;
    expect(await toolCall()).not.toContain(work);
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    expect(await toolCall()).toContain(line);
    expect(await toolCall()).not.toContain(work);
  });

  // pli_e6d6146a: a call the core offered the running turn is told at its next tool call.
  const side = "pli_000000000000000000000003";
  const HEAD =
    "Lervo work came to you while this turn runs; it is yours as if Lervo had called you after the turn:";
  const CALL = "The text Haru's next turn would start with.";
  const sideCall = { itemId: side, revision: 3, shown: [{ itemId: work, revision: 1 }] };
  const other = "pli_000000000000000000000004";

  /**
   * While the turn runs, Yuna answers the question Haru asked on another record of its own: the
   * answer calls Haru, and is also a change to Haru's other records.
   */
  async function answerSide(
    checkout: string,
    itemId = side,
    title = "Check the release",
    words: string | null = null,
  ): Promise<void> {
    await change(checkout, (ledger) =>
      assignWork(ledger, {
        itemId,
        by: yuna,
        to: haru,
        parentId: null,
        title,
        doneWhen: "It is checked",
        after: [],
        now,
      }),
    );
    await change(checkout, (ledger) => askWork(ledger, { itemId, by: haru, to: yuna }));
    const move = await change(checkout, (ledger) => returnWork(ledger, { itemId, by: yuna }));
    if (words !== null) expect(await keepAnswerWords(words, { move, by: yuna, at: now })).toBe("");
  }

  /** The core offers the call for it to Haru's running turn. */
  async function offerSide(): Promise<WorkOffers> {
    const offers = new WorkOffers();
    expect(await offers.offer(session, { ...sideCall, text: CALL, offeredAt: now })).toBe(
      "offered",
    );
    return offers;
  }

  it("names the answer on another record when no call was offered for it", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    const told = await toolCall();
    expect(told).toContain(side);
    expect(told).not.toContain(HEAD);
  });

  it.each([
    ["a change", true],
    ["how far it read with nothing to tell", false],
  ])(
    "says and records that it could not claim %s; the next tool call reads it",
    async (_, tells) => {
      const { checkout, toolCall } = await haruRunning();
      if (tells) {
        await toolCall();
        await answerSide(checkout);
      }
      const inTheWay = `${workToldPath()}.lock`;
      await rm(inTheWay, { force: true });
      await mkdir(inTheWay);
      const said = await toolCall();
      expect(said).toContain("hook_delivery_unfinished (work_change: failed");
      expect(said).not.toContain(side);
      expect(await missesIn(checkout)).toEqual([["failed", 1]]);
      await rm(inTheWay, { recursive: true });
      expect((await toolCall()).includes(side)).toBe(tells);
      expect(await toolCall()).not.toContain(side);
      expect(await missesIn(checkout)).toEqual([["failed", 1]]);
    },
  );

  // Orin on #3046: one place for all repositories kept the larger count of another one's changes.
  it("tells its own repository's changes after a call in one with more of them", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    const elsewhere = await storeRepository(directories);
    for (const n of [1, 2, 3, 4, 5])
      await answerSide(elsewhere, `pli_00000000000000000000001${n}`, `Check part ${n}`);
    await toolCall(undefined, elsewhere);
    await answerSide(checkout);
    expect(await toolCall()).toContain(side);
    expect(await toolCall()).not.toContain(side);
  });

  // Orin on #3046: calls made side by side each read the change before one of them kept it as told.
  it("tells a change in one of the tool calls made side by side", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    const answers = await Promise.all([toolCall(), toolCall(), toolCall(), toolCall()]);
    expect(answers.filter((answer) => answer.includes(side))).toHaveLength(1);
    expect(await missesIn(checkout)).toEqual([]);
  });

  it("still tells the call it took when another tool call claims the change first", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    await offerSide();
    await answerSide(checkout, other, "Check the notes");
    const take = WorkOffers.prototype.take;
    let first = "";
    const between = vi.spyOn(WorkOffers.prototype, "take").mockImplementationOnce(async function (
      this: WorkOffers,
      ...args
    ) {
      const taken = await take.apply(this, args);
      first = await toolCall();
      return taken;
    });
    const second = await toolCall();
    between.mockRestore();
    expect([first.includes(CALL), first.includes("Check the notes")]).toEqual([false, true]);
    expect([second.includes(CALL), second.includes("Check the notes")]).toEqual([true, false]);
  });

  it("puts an offered call back when it could not claim the change beside it", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    await offerSide();
    await answerSide(checkout, other, "Check the notes");
    const inTheWay = `${workToldPath()}.lock`;
    await rm(inTheWay, { force: true });
    await mkdir(inTheWay);
    expect(await toolCall()).not.toContain(CALL);
    await rm(inTheWay, { recursive: true });
    const next = await toolCall();
    expect(next).toContain(CALL);
    expect(next).toContain("Check the notes");
  });

  // Orin on #3046: the second one put the place back past what the first one had given back.
  it("loses no change when a session's first two answers both go out without it", async () => {
    const { checkout, toolCall } = await haruRunning("2026-12-03T03:00:00.000Z");
    // A tool call would make it, and would also be the session's first read.
    await mkdir(resolve(checkout, ".lervo/state"), { recursive: true });
    await answerSide(checkout);
    const first = (await linesWithin(checkout, 10_000))!;
    expect(first.text).toContain(side);
    await answerSide(checkout, other, "Check the notes");
    const second = (await linesWithin(checkout, 10_000))!;
    expect(second.text).toContain("Check the notes");
    expect(second.text).not.toContain(side);
    await first.withheld(1_000);
    await second.withheld(1_000);
    const next = await toolCall();
    expect(next).toContain(side);
    expect(next).toContain("Check the notes");
  });

  // Orin on #3046: a cold process took 34 calls to read this repository's history.
  it("says once that the work is not read yet, counts each time, and says it anew after a read", async () => {
    const { checkout, toolCall } = await haruRunning();
    const inNoTime = async () => {
      const ample = limitedTo({ workChange: 0 });
      try {
        return (await toolCall()).includes("hook_delivery_unfinished (work_change: deadline)");
      } finally {
        ample();
      }
    };
    expect([await inNoTime(), await inNoTime(), await inNoTime()]).toEqual([true, false, false]);
    expect(await missesIn(checkout)).toEqual([["deadline", 3]]);
    await toolCall();
    expect(await inNoTime()).toBe(true);
  });

  it("tells an offered call first, once, in place of its record's line elsewhere", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    const offers = await offerSide();
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    const told = await toolCall();
    expect(told.indexOf(HEAD)).toBeGreaterThan(-1);
    expect(told.indexOf(CALL)).toBeGreaterThan(told.indexOf(HEAD));
    expect(told.indexOf(`${work} \\"Merge the branch\\"`)).toBeGreaterThan(told.indexOf(CALL));
    expect(told).not.toContain(side);
    expect(await toolCall()).not.toContain(CALL);
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });

  // Bora on #1714: Haru never sees what its subagent's call is told.
  it("tells a subagent's tool call nothing and leaves it all for Haru's own next call", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    const offers = await offerSide();
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    const bySubagent = await toolCall("a1b2");
    expect(bySubagent).not.toContain(CALL);
    expect(bySubagent).not.toContain(work);
    expect(await offers.told(session)).toEqual([]);
    expect((await offers.of(session)).has(sideCall)).toBe(true);
    const own = await toolCall();
    expect(own).toContain(CALL);
    expect(own).toContain(`${work} \\"Merge the branch\\"`);
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });

  it("drops an offered call the records left behind; its record calls anew", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    const offers = await offerSide();
    await change(checkout, (ledger) => dropWork(ledger, { itemId: side, by: yuna, aside: true }));
    expect(await toolCall()).not.toContain(CALL);
    expect(await offers.told(session)).toEqual([]);
    expect((await offers.of(session)).has(sideCall)).toBe(false);
  });

  it("takes no call past the hook's deadline; the next tool call takes it", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    // The ledger is read to its end here, so the late call below still reads it.
    await toolCall();
    const offers = await offerSide();
    const late = await workChangeBeforeTool({
      evidenceRoot: checkout,
      provider: "claude",
      providerSessionId: SESSION,
      agent: { agentId: haru.agentId, conversationId: room },
      deadlineMs: performance.now() - 1,
      now: new Date(now),
    });
    expect(late?.text ?? "").not.toContain(CALL);
    expect(await offers.told(session)).toEqual([]);
    expect(await toolCall()).toContain(CALL);
  });

  // Orin on #1714: a take that waited for the offers' lock past the hook's deadline kept the call
  // as told after the hook had answered without it, and nothing told it again.
  it("takes no call while the offers' lock outlasts the hook's budget; the next tool call does", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = await offerSide();
    const file = (await readdir(workOffersDirectory())).find((name) => name.endsWith(".json"));
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let locked!: () => void;
    const isLocked = new Promise<void>((done) => (locked = done));
    const holder = withPrivateFileLock(resolve(workOffersDirectory(), file!), async () => {
      locked();
      await held;
    });
    await isLocked;
    const abandoned: Promise<unknown>[] = [];
    watchAbandonedTerminalWork((running) => abandoned.push(running));
    const ample = limitedTo({ workChange: 500 });
    try {
      const without = await toolCall();
      expect(without).not.toContain(CALL);
      expect(without).toContain("hook_delivery_unfinished (work_change: ");
    } finally {
      watchAbandonedTerminalWork(null);
      ample();
    }
    // A take still waiting for the lock would take the call once it is free.
    release();
    await holder;
    await Promise.allSettled(abandoned);
    expect(await offers.told(session)).toEqual([]);
    expect(await toolCall()).toContain(CALL);
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });

  // pli_fe059a9c: the deadline's timer can fire before `performance.now()` reaches the deadline, so
  // a take that got the offers' file then could finish after the hook answered without the call,
  // and kept it taken: no later tool call of the turn told it.
  it("puts back a call its take kept after the hook answered without it; the next tool call tells it", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = await offerSide();
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    const take = WorkOffers.prototype.take;
    let answered!: () => void;
    const out = new Promise<void>((done) => (answered = done));
    // The take keeps the call, then finishes only once the hook answered without it.
    const late = vi.spyOn(WorkOffers.prototype, "take").mockImplementationOnce(async function (
      this: WorkOffers,
      ...args
    ) {
      const taken = await take.apply(this, args);
      vi.advanceTimersByTime(500);
      await out;
      return taken;
    });
    const abandoned: Promise<unknown>[] = [];
    watchAbandonedTerminalWork((running) => abandoned.push(running));
    const ample = limitedTo({ workChange: 500 });
    clockOfTheTest();
    try {
      expect(await toolCall()).not.toContain(CALL);
    } finally {
      vi.useRealTimers();
      watchAbandonedTerminalWork(null);
      late.mockRestore();
      ample();
    }
    answered();
    await Promise.allSettled(abandoned);
    expect(abandoned.length).toBeGreaterThan(0);
    expect(await offers.told(session)).toEqual([]);
    // The turn's own line was lost then too: it was kept as told before the answer went out.
    const next = await toolCall();
    expect(next).toContain(CALL);
    expect(next).toContain(`${work} \\"Merge the branch\\": ${yuna.agentId} dropped it`);
    expect(await toolCall()).not.toContain(work);
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });

  /** Haru's next lines, read with the room the hook's answer leaves them. */
  function linesWithin(checkout: string, characters: number) {
    return workChangeBeforeTool({
      evidenceRoot: checkout,
      provider: "claude",
      providerSessionId: SESSION,
      agent: { agentId: haru.agentId, conversationId: room },
      now: new Date(now),
      room: characters,
    });
  }

  // Orin on #1714 (pli_88758379): a call longer than the room the answer had left was kept as told,
  // though the provider showed only a preview of it.
  it("takes a call only while it fits the room, to the character", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = await offerSide();
    const fits = HEAD.length + 2 + CALL.length;
    expect(await linesWithin(checkout, fits - 1)).toBeNull();
    expect((await offers.of(session)).has(sideCall)).toBe(true);
    const lines = await linesWithin(checkout, fits);
    expect(lines?.text).toBe(`${HEAD}\n\n${CALL}`);
    await lines!.shown();
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });

  it("counts the turn's own line before the calls take the room", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = await offerSide();
    await change(checkout, (ledger) => dropWork(ledger, { itemId: work, by: yuna, aside: false }));
    const lines = await linesWithin(checkout, HEAD.length + 2 + CALL.length);
    expect(lines?.text).toContain(`${work} "Merge the branch"`);
    expect(lines?.text).not.toContain(CALL);
    await lines!.shown();
    expect(await offers.told(session)).toEqual([]);
    expect((await offers.of(session)).has(sideCall)).toBe(true);
  });

  // Orin on #1714 (pli_c433965c): the room was counted with the other records' list whole, but the
  // text was made without the called record, and the list shows only its last lines: the line it
  // hid behind the called one then showed, and the text outgrew the room.
  it("counts the other records' list as the call leaves it, with the line it no longer hides", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    const WORDS = `${"답".repeat(3_000)}END-OF-ANSWER`;
    await answerSide(checkout, "pli_000000000000000000000010", "Read the long answer", WORDS);
    for (const n of [1, 2, 3, 4, 5])
      await answerSide(checkout, `pli_00000000000000000000001${n}`, `Check part ${n}`);
    await answerSide(checkout);
    const offers = await offerSide();
    const characters = 2_000;
    const lines = await linesWithin(checkout, characters);
    expect(lines?.text).toContain("earlier changes are not listed");
    expect(lines?.text).not.toContain(CALL);
    expect(lines?.text).not.toContain("END-OF-ANSWER");
    expect(lines!.text.length).toBeLessThanOrEqual(characters);
    await lines!.shown();
    expect(await offers.told(session)).toEqual([]);
    expect((await offers.of(session)).has(sideCall)).toBe(true);
  });

  it("leaves a call longer than the provider's limit for after the turn, and tells the rest", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await answerSide(checkout, other, "Check the notes");
    await toolCall();
    const offers = new WorkOffers();
    const long = { ...sideCall, itemId: other, shown: [] };
    const LONG = `${"가".repeat(answerLimit("claude") + 1)}END-OF-CALL`;
    expect(await offers.offer(session, { ...long, text: LONG, offeredAt: now })).toBe("offered");
    expect(await offers.offer(session, { ...sideCall, text: CALL, offeredAt: now })).toBe(
      "offered",
    );
    const told = JSON.parse(await toolCall()).hookSpecificOutput.additionalContext as string;
    expect(told.length).toBeLessThanOrEqual(answerLimit("claude"));
    expect(told).not.toContain("END-OF-CALL");
    expect(told).toContain(CALL);
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
    expect((await offers.of(session)).has(long)).toBe(true);
    expect(await toolCall()).not.toContain("END-OF-CALL");
  });

  /** A call from Nari with the owner's words of `origin`, as the core offers it. */
  function longCall(itemId: string, origin: string, said: string, words: string) {
    const parts = [`[Lervo room] From Nari:\n${said}`, words, "[Lervo room] Results:\n- one"];
    const from = parts[0]!.length + 2;
    return {
      ...{ itemId, revision: 3, shown: [], offeredAt: now, text: parts.join("\n\n") },
      ownerWords: [{ origin, records: [itemId], from, to: from + words.length }],
      brief: `[Lervo room] In brief. Read it with \`lervo work list ${itemId}\`.`,
    };
  }
  const contextOf = (answer: string): string =>
    answer === "" ? "" : JSON.parse(answer).hookSpecificOutput.additionalContext;

  // pli_c4d9db32: 24 of 24 calls over the limit stayed silent until the turn ended.
  it("tells a call the owner's words make too long at the next tool call, without them", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = new WorkOffers();
    const long = longCall(side, root, "It is approved.", "말".repeat(answerLimit("claude")));
    await offers.offer(session, long);
    const told = contextOf(await toolCall());
    expect(told).toContain("From Nari:\nIt is approved.\n\n[Lervo room] The owner's words behind");
    expect(told).toContain(
      "they do not fit beside this tool call. Read them with `lervo work list",
    );
    expect(told).toContain("[Lervo room] Results:\n- one");
    expect(told).not.toContain("말말");
    expect(told.length).toBeLessThanOrEqual(answerLimit("claude"));
    expect(await offers.told(session)).toEqual([
      { itemId: side, revision: 3, shown: [], toldAt: now },
    ]);
    expect(await offers.readWhole(session, side, now)).toBe(long.text);
  });

  it("gives notice of a call whose own message is too long, and counts it as told once it is read", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = new WorkOffers();
    const long = longCall(side, root, "승인".repeat(answerLimit("claude")), "Go on.");
    await offers.offer(session, long);
    expect(contextOf(await toolCall())).toContain(long.brief);
    expect(await toolCall()).not.toContain("In brief.");
    expect(await offers.told(session)).toEqual([]);
    expect(await offers.readWhole(session, side, now)).toBe(long.text);
    expect((await offers.told(session)).map(({ itemId }) => itemId)).toEqual([side]);
  });

  // Nari on #2823: about one answer in ten has little room, and the next one can tell the call.
  it("waits a minute for an answer with room before it gives notice of a call one could tell", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = new WorkOffers();
    const call = longCall(side, root, "It is approved. ".repeat(60), "Go on.");
    await offers.offer(session, call);
    const crowded = (at: string) =>
      workChangeBeforeTool({
        evidenceRoot: checkout,
        provider: "claude",
        providerSessionId: SESSION,
        agent: { agentId: haru.agentId, conversationId: room },
        now: new Date(at),
        room: 400,
        emptyRoom: answerLimit("claude"),
      });
    expect(await crowded("2026-12-03T04:00:59.000Z")).toBeNull();
    const late = await crowded("2026-12-03T04:01:00.000Z");
    expect(late?.text).toContain(call.brief);
    await late!.withheld(1_000);
    expect(contextOf(await toolCall())).toContain(call.text);
  });

  // Nari on #2823 (pli_d0fcca34): the wait lives on the empty room the hook itself passes on.
  it("waits in the hook too, when only this answer's other lines leave a call no room", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const call = longCall(side, root, "a".repeat(answerLimit("claude") - 1_500), "Go on.");
    await new WorkOffers().offer(session, call);
    const PROGRAM = "p".repeat(2_000);
    await new OutgrownCommands().keep(session, {
      ...{ program: PROGRAM, bytes: 2, limitBytes: 1, ended: true, reportedAt: now },
    });
    const crowded = contextOf(await toolCall());
    expect(crowded).toContain(PROGRAM);
    expect(crowded).not.toContain(call.brief);
    const next = contextOf(await toolCall());
    expect(next).not.toContain(PROGRAM);
    expect(next).toContain(call.text);
  });

  it("shows a turn the owner's words of one message once, in one answer and in a later one", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    const third = "pli_000000000000000000000005";
    for (const itemId of [side, other, third]) await answerSide(checkout, itemId, itemId);
    await toolCall();
    const offers = new WorkOffers();
    const WORDS = "The owner said this.";
    await offers.offer(session, longCall(side, root, "First.", WORDS));
    await offers.offer(session, longCall(other, root, "Second.", WORDS));
    const both = contextOf(await toolCall());
    expect(both).toContain("First.");
    expect(both).toContain("Second.");
    expect(both.split(WORDS)).toHaveLength(2);
    await offers.offer(session, longCall(third, root, "Third.", WORDS));
    const later = contextOf(await toolCall());
    expect(later).toContain("Third.");
    expect(later).not.toContain(WORDS);
    expect(later).toContain("this turn was shown them before. Read them with `lervo work list");
    expect(await offers.told(session)).toHaveLength(3);
  });

  it("keeps a taken call as told only once the answer that tells it is out", async () => {
    const { checkout, toolCall } = await haruRunning();
    await toolCall();
    await answerSide(checkout);
    await toolCall();
    const offers = await offerSide();
    const lines = await workChangeBeforeTool({
      evidenceRoot: checkout,
      provider: "claude",
      providerSessionId: SESSION,
      agent: { agentId: haru.agentId, conversationId: room },
      now: new Date(now),
    });
    expect(lines?.text).toContain(CALL);
    // Its answer never went out: no later tool call tells it, and the turn's end calls it anew.
    expect(await offers.told(session)).toEqual([]);
    expect(await toolCall()).not.toContain(CALL);
    await lines!.shown();
    expect(await offers.told(session)).toEqual([{ ...sideCall, toldAt: now }]);
  });
});

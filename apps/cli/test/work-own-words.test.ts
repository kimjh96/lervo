// pli_50ee5baf: on 12-26 Nari rested while four reviews waited for the turn that had handed them
// over, since only that turn's last message said what they were about. The real command, records,
// and work room show that a change with its own words starts its agent while that turn runs on.
import { rm } from "node:fs/promises";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  EMPTY_WORK_LEDGER,
  ownerWrote,
  sha256,
  type WorkAgent,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { runWorkCommand } from "../src/work-command.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import { OwnWords } from "../src/work-own-words.js";
import { WorkRoom } from "../src/work-room.js";
import {
  EXCHANGE_CHARACTERS,
  persistWorkWords,
  readWorkWords,
  workWordsDirectory,
} from "../src/work-words-store.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
/** The record of the owner's message, which Juno's turn is for. */
const ROOT = `pli_${"1".repeat(24)}`;
const TERMS = ["--title", "Review the parser", "--done-when", "A verdict"];
const NEXT_TERMS = ["--title", "Review the printer", "--done-when", "A verdict"];

/** Juno's turn for the owner's words runs, and Orin rests. */
async function setup() {
  const { root, juno, orin, joined } = await repository(22);
  const haru = await joined();
  const store = async <T>(use: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return use(storage);
    } finally {
      await storage.close();
    }
  };
  await store((storage) =>
    moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: party(juno),
          itemId: ROOT,
          title: "The owner's message",
          startsTurn: true,
          now: new Date().toISOString(),
        }),
      {
        now: new Date().toISOString(),
        providerSessionDigest: sha256(`claude\0${sessionOf(juno)}`),
      },
    ),
  );
  const running = new Set([sessionOf(juno)]);
  const traces: string[] = [];
  const { memory: _memory, ...ports } = residentRoomPorts(
    () => ({
      runs: (sessionId) => running.has(sessionId),
      judging: () => false,
      stopUnsaved: () => false,
      handsOut: () => true,
    }),
    (line) => traces.push(line),
    () => undefined,
  );
  const context = (agentId: string): RoomContext => ({
    workspaceId: CONVERSATION,
    projectId: "prj_sessionfixture1",
    repositoryRoot: root,
    provider: "claude",
    agentId,
    leadAgentId: juno,
    team: [juno, orin, haru].map((each) => ({
      agentId: each,
      displayName: each === juno ? "Juno" : each === orin ? "Orin" : "Haru",
      role: "Engineer",
    })) as unknown as RoomContext["team"],
    sessions: new Map([juno, orin, haru].map((each) => [each, sessionOf(each)])),
  });
  const room = new WorkRoom({
    ...ports,
    roots: async () => [root],
    contextOf: async () => context(juno),
  });
  return {
    root,
    juno,
    orin,
    haru,
    running,
    traces,
    room,
    /** The called agent's turn begins. */
    began: async (turn: RoomDelivery) => {
      await room.began(context(turn.agentId), sessionOf(turn.agentId), turn.deliveryId);
      running.add(sessionOf(turn.agentId));
    },
    /** The agent's turn ends in these words; what the look after it gives out. */
    ended: async (agentId: string, text: string) => {
      running.delete(sessionOf(agentId));
      await room.ended(context(agentId), sessionOf(agentId), {
        end: { kind: "normal" },
        text,
        said: [],
        shown: [],
        background: false,
        startedMs: null,
      });
      return room.due();
    },
    ledger: () => store((storage) => readWorkLedger(storage)),
    words: (itemId: string) => readWorkWords(itemId, workWordsDirectory(caller(juno))),
    run: async (agentId: string, ...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand([...args, "--json"], session.value, caller(agentId));
      const answer = JSON.parse(session.stdout.join("")) as {
        record?: WorkRecord;
        warnings?: string[];
        error?: { code: string; message: string };
      };
      return { code, ...answer };
    },
  };
}
type At = Awaited<ReturnType<typeof setup>>;
const assign = (at: At, ...words: string[]) =>
  at.run(at.juno, "assign", "--to", at.orin, ...TERMS, "--parent", ROOT, ...words);

describe("a change says its own words (pli_50ee5baf)", () => {
  it("starts the rested agent with the message while the turn that handed the work over runs on", async () => {
    const at = await setup();
    const { record } = await assign(at, "--message", "Look at the empty line first.");
    const turns = await at.room.due();
    expect(
      turns.map(({ agentId }) => agentId),
      at.traces.join("\n"),
    ).toEqual([at.orin]);
    expect(turns[0]!.text).toContain("Look at the empty line first.");
    expect(turns[0]!.text).toContain(record!.itemId);
    expect(at.running.has(sessionOf(at.juno))).toBe(true);
    // The turn's last message is about its own work by then, and is kept with no record it handed.
    await at.began(turns[0]!);
    expect(await at.ended(at.juno, "The release notes are done.")).toEqual([]);
    expect((await at.words(record!.itemId)).map(({ text }) => text)).toEqual([
      "Look at the empty line first.",
    ]);
  }, 30_000);

  it("holds a change without words of its own until its turn ends, as an earlier command makes one", async () => {
    const at = await setup();
    await assign(at, "--message", "Look at the empty line first.");
    // An earlier command wrote the change and kept nothing beside it.
    await rm(workWordsDirectory(caller(at.juno)), { recursive: true });
    expect(await at.room.due()).toEqual([]);
    expect(at.traces.join("\n")).toContain("work_call_held reason=writing");
    const turns = await at.ended(at.juno, "Orin, the parser drops a line.");
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.orin]);
    expect(turns[0]!.text).toContain("Orin, the parser drops a line.");
  }, 30_000);

  it("refuses each change that calls another agent and says nothing, and changes nothing", async () => {
    const at = await setup();
    const silent = async (agentId: string, ...args: string[]) => {
      const before = (await at.ledger()).records;
      const refused = await at.run(agentId, ...args);
      expect(refused).toMatchObject({ code: 1, error: { code: "work_usage" } });
      expect(refused.error!.message).toContain("--message <text>");
      expect(refused.error!.message).toContain("Nothing was changed.");
      expect([...(await at.ledger()).records.values()]).toEqual([...before.values()]);
    };
    await silent(at.juno, "assign", "--to", at.orin, ...TERMS);
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    await silent(at.orin, "done", itemId);
    // Dropping the work readies what waits for it, which calls Orin on the next piece.
    const to = ["assign", "--to", at.orin, ...NEXT_TERMS, "--parent", ROOT, "--after", itemId];
    await silent(at.juno, ...to);
    const next = await at.run(at.juno, ...to, "--message", "Then the printer.");
    expect(next.code, next.error?.message).toBe(0);
    await silent(at.juno, "drop", itemId);
    const dropped = await at.run(at.juno, "drop", itemId, "--message", "Go on without it.");
    expect(dropped.code, dropped.error?.message).toBe(0);
    const [turn] = await at.room.due();
    expect(turn).toMatchObject({ agentId: at.orin });
    expect(turn!.text).toContain("Then the printer.");
    expect(turn!.text).toContain("Go on without it.");
    // Work of the agent's own calls nobody, so it needs no words.
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...TERMS);
    expect(own.code).toBe(0);
  }, 60_000);

  it("refuses a message that says nothing, is too long, or comes beside other words", async () => {
    const at = await setup();
    const refused = async (...args: string[]) => (await assign(at, ...args)).error?.message;
    const bounds = `1 to ${EXCHANGE_CHARACTERS} characters`;
    expect(await refused("--message", "  ")).toContain(bounds);
    expect(await refused("--message", "x".repeat(EXCHANGE_CHARACTERS + 1))).toContain(bounds);
    for (const [action, other] of [
      ["done", "--problem"],
      ["return", "--answer"],
      ["return", "--reason"],
    ] as const) {
      const both = await at.run(at.orin, action, ROOT, other, "why", "--message", "also");
      expect(both.error?.message).toContain(`Give one of --message and ${other}.`);
    }
    expect((await at.ledger()).records.size).toBe(1);
  }, 60_000);

  it("says that a message reached nobody when the change calls no other agent", async () => {
    const at = await setup();
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...TERMS, "--message", "Hello.");
    expect(own.code).toBe(0);
    expect(own.warnings).toEqual([
      "This change called no other agent, so --message reached nobody.",
    ]);
    expect(await at.words(own.record!.itemId)).toEqual([]);
  }, 30_000);

  it("says that the message of work already open was not sent", async () => {
    const at = await setup();
    const first = await assign(at, "--message", "Look first.");
    const again = await assign(at, "--message", "Look last.");
    expect(again.record!.itemId).toBe(first.record!.itemId);
    expect(again.warnings).toEqual([
      "This work was already open as it is, so nothing changed and --message was not sent.",
    ]);
    expect((await at.words(first.record!.itemId)).map(({ text }) => text)).toEqual(["Look first."]);
  }, 30_000);

  it("carries the message of each agent when work is handed on before its first call", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look at the empty line first.")).record!;
    const on = ["assign", itemId, "--to", at.haru];
    const handed = await at.run(at.orin, ...on, "--message", "I am on the release.");
    expect(handed.code, handed.error?.message).toBe(0);
    const turns = await at.room.due();
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.haru]);
    expect(turns[0]!.text).toContain("From Orin");
    expect(turns[0]!.text).toContain("I am on the release.");
    expect(turns[0]!.text).toContain("Message from Juno:\nLook at the empty line first.");
  }, 30_000);

  it("keeps the result's message with the record it calls the asker on", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    const [turn] = await at.room.due();
    await at.began(turn!);
    await at.ended(at.juno, "The release notes are done.");
    const done = await at.run(at.orin, "done", itemId, "--message", "The parser drops a line.");
    expect(done.code, done.error?.message).toBe(0);
    const turns = await at.room.due();
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.juno]);
    expect(turns[0]!.text).toContain("The parser drops a line.");
  }, 30_000);

  it("takes back the words of a move that is decided again or was not written", async () => {
    const at = await setup();
    const { record } = await assign(at, "--message", "Look first.");
    const environment = caller(at.juno);
    const said = { by: party(at.juno), at: new Date().toISOString() };
    const words = new OwnWords(
      { message: "Second thought.", problem: undefined, answer: null, reason: null, asked: null },
      said,
      "assign",
      () => EMPTY_WORK_LEDGER,
      environment,
    );
    const moveTo = (revision: number) => ({
      ok: true as const,
      itemId: record!.itemId,
      events: [
        {
          type: "plan.work.changed" as const,
          payload: {
            record: { ...record!, revision, callRevision: revision },
            cause: "assigned" as const,
            by: party(at.juno),
          },
        },
      ],
    });
    const kept = async () =>
      (await at.words(record!.itemId)).map(({ text, revision }) => [text, revision]);
    await words.keep(moveTo(7) as unknown as Parameters<typeof words.keep>[0]);
    await words.keep(moveTo(8) as unknown as Parameters<typeof words.keep>[0]);
    expect(await kept()).toEqual([
      ["Look first.", record!.revision],
      ["Second thought.", 8],
    ]);
    await words.forget();
    expect(await kept()).toEqual([["Look first.", record!.revision]]);
    // A turn's own words are never taken back with them.
    await persistWorkWords(workWordsDirectory(environment))({
      ledger: await at.ledger(),
      agent: party(at.juno),
      itemIds: [record!.itemId],
      text: "My turn's last words.",
    });
    await words.keep(moveTo(9) as unknown as Parameters<typeof words.keep>[0]);
    await words.forget();
    expect((await kept()).map(([text]) => text)).toEqual(["Look first.", "My turn's last words."]);
  }, 30_000);
});

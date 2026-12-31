// One room with the real command, records, and work room: Juno's turn for the owner's words runs,
// and the other agents rest. A test says a change and sees what its call does (pli_50ee5baf).
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  ownerWrote,
  sha256,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { expect } from "vitest";

import type { RoomContext, RoomDelivery } from "../src/room-delivery.js";
import { runWorkCommand } from "../src/work-command.js";
import { residentRoomPorts } from "../src/work-link-resident.js";
import { WorkRoom } from "../src/work-room.js";
import { readWorkWords, workMovesPath, workWordsDirectory } from "../src/work-words-store.js";
import { caller, CONVERSATION, io, repository, sessionOf } from "./agent-session-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";

export const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
/** The record of the owner's message, which Juno's turn is for. */
export const ROOT = `pli_${"1".repeat(24)}`;
export const TERMS = ["--title", "Review the parser", "--done-when", "A verdict"];
export const NEXT_TERMS = ["--title", "Review the printer", "--done-when", "A verdict"];

/** Juno's turn for the owner's words runs, and Orin rests. */
export async function setup() {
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
    /** A change the core writes itself, such as a wait's end: it says no words and takes no lock. */
    coreWrites: (decide: (ledger: WorkLedger) => WorkMove) =>
      store((storage) => moveWork(storage, decide, { now: new Date().toISOString() })),
    ledger: () => store((storage) => readWorkLedger(storage)),
    /** What a command of this project locks while it writes its change. */
    movesPath: () => store(({ manifest }) => workMovesPath(manifest.projectId, caller(juno))),
    words: (itemId: string) => readWorkWords(itemId, workWordsDirectory(caller(juno))),
    run: async (agentId: string, ...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand(
        [...(await withOrigin(args, root, caller(agentId))), "--json"],
        session.value,
        caller(agentId),
      );
      const answer = JSON.parse(session.stdout.join("")) as {
        record?: WorkRecord;
        warnings?: string[];
        error?: { code: string; message: string };
      };
      return { code, ...answer };
    },
    /** The same command for a caller that reads text, with what each stream says. */
    runText: async (agentId: string, ...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand(args, session.value, caller(agentId));
      return { code, stdout: session.stdout.join(""), stderr: session.stderr.join("") };
    },
  };
}
export type At = Awaited<ReturnType<typeof setup>>;
export const assign = (at: At, ...words: string[]) =>
  at.run(at.juno, "assign", "--to", at.orin, ...TERMS, "--parent", ROOT, ...words);

/** Haru's next piece, which waits for the record named. */
export const shipAfter = (at: At, itemId: string, title = "Ship it") => {
  const terms = ["--title", title, "--done-when", "Shipped", "--parent", ROOT];
  return at.run(
    at.juno,
    ...["assign", "--to", at.haru, ...terms, "--after", itemId],
    ...["--message", "Ship after the verdict."],
  );
};

/** Orin's turn reviews what Haru built, and Haru's next piece waits for the verdict. */
export async function reviewed() {
  const at = await setup();
  const build = ["assign", "--to", at.haru, ...TERMS, "--parent", ROOT, "--message", "Build it."];
  const work = (await at.run(at.juno, ...build)).record!.itemId;
  for (const turn of await at.room.due()) await at.began(turn);
  expect((await at.run(at.haru, "done", work, "--message", "Built.")).code).toBe(0);
  await at.ended(at.haru, "It is built.");
  const terms = [...NEXT_TERMS, "--reviews", work, "--message", "Review it."];
  const review = await at.run(at.juno, "assign", "--to", at.orin, ...terms);
  expect(review.code, review.error?.message).toBe(0);
  const ship = await shipAfter(at, review.record!.itemId);
  expect(ship.code, ship.error?.message).toBe(0);
  for (const turn of await at.room.due()) await at.began(turn);
  expect(at.running.has(sessionOf(at.orin))).toBe(true);
  expect(at.running.has(sessionOf(at.haru))).toBe(false);
  return { at, work, review: review.record!.itemId, ship: ship.record!.itemId };
}

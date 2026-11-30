import type { HostedDecodedEvent, HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { ConversationNote } from "../src/conversation-notes.js";
import { envelopeText } from "../src/room-envelope.js";
import { RoomLink } from "../src/room-link.js";
import { type DeliveredTurnEnd, deliveredTurnEnd } from "../src/room-recovery.js";
import type { RoomContext } from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import type { RoutingFile } from "../src/room-routing-store.js";

const delivered = envelopeText({
  from: "Elio",
  role: "Product Owner",
  message: "@Ciel please implement retries.",
  recent: [],
  reason: "mention",
});

async function* transcript(
  items: readonly (readonly [HostedTranscriptItem["content"], number, true?])[],
): AsyncGenerator<HostedTranscriptItem> {
  for (const [content, createdAtMs, endsTurn] of items)
    yield { content, createdAtMs, ...(endsTurn === true ? { endsTurn } : {}) };
}

const user = (text: string) => ({ kind: "user_message" as const, text });
const agent = (text: string) => ({ kind: "agent_message" as const, text });

describe("reading a delivered turn back from its transcript", () => {
  it("finds the turn by its delivery's time and answers the message it ended with", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 100],
        [agent("An older answer."), 200, true],
        [user(delivered), 10_000],
        [agent("Reading the code."), 10_100],
        [agent("Implemented with a 2 s default."), 10_200, true],
        // A turn the provider started itself afterwards is not the delivered turn's.
        [agent("The background build passed."), 10_900, true],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Implemented with a 2 s default.", ended: true });
  });

  it("says a turn still runs when nothing marks its end", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 10_000],
        [agent("Reading the code."), 10_100],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Reading the code.", ended: false });
  });

  it("takes the next turn as the end of a turn whose provider marks none", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 10_000],
        [agent("Implemented."), 10_100],
        [user("Thanks. Now the docs."), 20_000],
        [agent("Updating the docs."), 20_100],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Implemented.", ended: true });
  });

  it("keeps the turn open across the person's answer to its question", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 10_000],
        [{ kind: "question", text: "Seconds or milliseconds?" }, 10_100],
        [user("Seconds."), 10_200],
        [agent("Implemented in seconds."), 10_300, true],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Implemented in seconds.", ended: true });
  });

  it("answers null when the transcript holds no turn delivered from then on", async () => {
    const items = transcript([
      [user(delivered), 100],
      [agent("An older answer."), 200, true],
      [user("The owner's own turn."), 10_000],
    ]);
    expect(await deliveredTurnEnd(items, 10_000)).toBeNull();
  });
});

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
];
const agentOf: Record<string, string> = { "s-elio": "agt_elio", "s-ciel": "agt_ciel" };

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

const owner = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

/** A host whose resident process can end and start again over the same routing state file. */
function host(readTurn: () => Promise<DeliveredTurnEnd | null>) {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const file: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  const tasks: Promise<void>[] = [];
  const notes: ConversationNote[] = [];
  const settle = async () => {
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
  };
  const load = (sessionId: string): Promise<RoomContext | null> =>
    Promise.resolve({
      workspaceId: "wsp_1",
      projectId: "prj_1",
      repositoryRoot: "/repo",
      provider: "claude",
      agentId: agentOf[sessionId] ?? "agt_elio",
      team,
      sessions: new Map([
        ["agt_elio", "s-elio"],
        ["agt_ciel", "s-ciel"],
      ]),
    });
  const start = async () => {
    const link = new RoomLink(
      load,
      (task) => void tasks.push(task),
      undefined,
      undefined,
      () => Promise.resolve(),
      (note) => Promise.resolve(void notes.push(note)),
      undefined,
      { file, readTurn },
    );
    await link.restored;
    await settle();
    return link;
  };
  /** Elio mentions Ciel, the session host sends the delivery, and the process ends there. */
  const deliverThenEnd = async () => {
    const link = await start();
    link.opened("d1", "s-elio", true);
    link.opened("d2", "s-ciel", true);
    await settle();
    link.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] =
      link.output("d1", "s-elio", said("@Ciel please implement retries.")).deliveries ?? [];
    if (delivery === undefined) throw new Error("The mention made no delivery.");
    link.sent("d2", "s-ciel", delivery.deliveryId, owner(delivery.text));
    await settle();
  };
  return { start, deliverThenEnd, settle, notes, open: () => kept.receipts.length };
}

const nothing: HostedDecodedEvent[] = [{ kind: "delta", text: "" }];

describe("a room that recovers answers after its resident core restarted", () => {
  it("returns the answer of a turn that ended while no process followed it", async () => {
    let read = 0;
    const { start, deliverThenEnd, settle, notes, open } = host(() => {
      read += 1;
      return Promise.resolve({ text: "Implemented with a 2 s default.", ended: true });
    });
    await deliverThenEnd();
    expect(open()).toBe(1);

    // No decoder is open yet: the start itself finds the turn its transcript shows ended.
    const link = await start();
    expect(read).toBe(1);
    expect(notes.map((note) => note.text)).toEqual(["Implemented with a 2 s default."]);
    link.opened("d7", "s-elio", true);
    await settle();
    const carried = link.output("d7", "s-elio", nothing).deliveries ?? [];
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(carried[0]?.text).toContain("Implemented with a 2 s default.");
    // Carried once, and the turn is closed for every later process.
    expect(link.output("d7", "s-elio", nothing).deliveries).toEqual([]);
    await settle();
    expect(open()).toBe(0);
    const later = await start();
    later.opened("d8", "s-elio", true);
    await settle();
    expect(later.output("d8", "s-elio", nothing).deliveries).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it("leaves a turn that still runs to its own end", async () => {
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Reading the code.", ended: false }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    expect(notes).toEqual([]);
    const ended = link.output("d7", "s-ciel", said("Implemented.")).deliveries ?? [];
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
    await settle();
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
    expect(link.output("d7", "s-ciel", nothing).deliveries).toEqual([]);
  });

  it("reads back a turn whose last message this process did not follow", async () => {
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: false }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    // The decoder opened again after the message: only the turn's end arrives.
    expect(
      link.output("d7", "s-ciel", [{ kind: "status", event: "turn_finished" }]).deliveries,
    ).toEqual([]);
    await settle();
    const carried = link.output("d7", "s-ciel", nothing).deliveries ?? [];
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("takes the session's next turn as the end of a turn whose provider marks none", async () => {
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: false }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    expect(link.output("d7", "s-ciel", nothing).deliveries).toEqual([]);
    link.sent("d7", "s-ciel", undefined, owner("Thanks. Now the docs."));
    await settle();
    const carried = link.output("d7", "s-ciel", nothing).deliveries ?? [];
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes).toHaveLength(1);
  });

  it("routes nothing again for a turn another process routed while its transcript was read", async () => {
    let reading: () => Promise<DeliveredTurnEnd | null> = () =>
      Promise.resolve({ text: "Reading the code.", ended: false });
    const { start, settle, notes } = host(() => reading());
    // During a CLI upgrade the old process still holds Ciel's turn; the new one takes new work.
    const old = await start();
    old.opened("d1", "s-elio", true);
    old.opened("d2", "s-ciel", true);
    await settle();
    old.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] =
      old.output("d1", "s-elio", said("@Ciel please implement retries.")).deliveries ?? [];
    old.sent("d2", "s-ciel", delivery?.deliveryId, owner(delivery?.text ?? ""));
    await settle();
    const current = await start();

    // The old process routes the turn's end while the new one reads the transcript.
    reading = () => {
      const ended = old.output("d2", "s-ciel", said("Implemented.")).deliveries ?? [];
      expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
      return Promise.resolve({ text: "Implemented.", ended: true });
    };
    current.opened("d9", "s-ciel", true);
    await settle();
    expect(current.output("d9", "s-ciel", nothing).deliveries).toEqual([]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("closes a turn known to be over whose transcript cannot say what it ended with", async () => {
    const { start, deliverThenEnd, settle, notes, open } = host(() => Promise.resolve(null));
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    expect(open()).toBe(1);
    link.sent("d7", "s-ciel", undefined, owner("Thanks. Now the docs."));
    await settle();
    expect(open()).toBe(0);
    expect(notes).toEqual([]);
    // What Ciel owed Elio is still owed, so Ciel's next turn answers.
    const ended = link.output("d7", "s-ciel", said("Docs updated.")).deliveries ?? [];
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
  });
});

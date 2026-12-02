import type { HostedDecodedEvent, HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { ConversationNote } from "../src/conversation-notes.js";
import { deliveryDigest, envelopeText, LEGACY_PAUSED_SUMMARY } from "../src/room-envelope.js";
import { RoomLink, type RoomOutput } from "../src/room-link.js";
import { type DeliveredTurnEnd, deliveredTurnEnd } from "../src/room-recovery.js";
import type { RoomContext, RoomDelivery } from "../src/room-router.js";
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
    expect(end).toEqual({
      text: "Implemented with a 2 s default.",
      endedAtMs: 10_200,
      ended: true,
    });
  });

  it("says a turn still runs when nothing marks its end", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 10_000],
        [agent("Reading the code."), 10_100],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Reading the code.", endedAtMs: 10_100, ended: false });
  });

  it("takes the next delivered turn as the end of a turn whose provider marks none", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(delivered), 10_000],
        [agent("Implemented."), 10_100],
        // The session host writes a delivery only while no turn runs.
        [user(delivered), 900_000],
        [agent("Another turn."), 900_100],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Implemented.", endedAtMs: 10_100, ended: true });
  });

  it("says a turn was cut off when another delivery follows it without its own end mark", async () => {
    const cutTurn = [
      [user(delivered), 10_000],
      [agent("Reading the code."), 10_100],
    ] as const;
    // The provider's process ended there; the session resumed for its next delivery.
    const next = (marked: boolean) =>
      [
        [user(delivered), 900_000] as const,
        marked
          ? ([agent("Another turn."), 900_100, true] as const)
          : ([agent("Another turn."), 900_100] as const),
      ] as const;
    const cut = { text: "Reading the code.", endedAtMs: 10_100, ended: true, cut: true };
    // The transcript marks other turns' ends, so the missing mark means the turn never ended.
    const earlier = [
      [user("An earlier turn."), 100] as const,
      [agent("Done."), 200, true] as const,
    ];
    expect(
      await deliveredTurnEnd(transcript([...earlier, ...cutTurn, ...next(false)]), 10_000),
    ).toEqual(cut);
    // A session that joined with this delivery has no turn before it: a mark after it counts.
    expect(await deliveredTurnEnd(transcript([...cutTurn, ...next(true)]), 10_000)).toEqual(cut);
    // A transcript that marks nothing anywhere cannot tell, and the later delivery is the end.
    expect(await deliveredTurnEnd(transcript([...cutTurn, ...next(false)]), 10_000)).toEqual({
      text: "Reading the code.",
      endedAtMs: 10_100,
      ended: true,
    });
  });

  it("goes on past the owner's words, which the session host writes into a running turn", async () => {
    const spoken = [
      [user(delivered), 10_000],
      [agent("Reading the code."), 10_100],
      [user("Also add a test."), 20_000],
      [agent("Implemented, with a test."), 20_100],
    ] as const;
    expect(await deliveredTurnEnd(transcript(spoken), 10_000)).toEqual({
      text: "Implemented, with a test.",
      endedAtMs: 20_100,
      ended: false,
    });
    expect(
      await deliveredTurnEnd(
        transcript([...spoken, [agent("All done."), 30_000, true] as const]),
        10_000,
      ),
    ).toEqual({ text: "All done.", endedAtMs: 30_000, ended: true });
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
    expect(end).toEqual({ text: "Implemented in seconds.", endedAtMs: 10_300, ended: true });
  });

  it("reads the paused exchange's summary turn by its own line", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(LEGACY_PAUSED_SUMMARY), 10_000],
        [agent("Summary for the owner."), 10_500, true],
        [user(delivered), 900_000],
        [agent("Implemented with a 2 s default. @Elio please review."), 900_500, true],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Summary for the owner.", endedAtMs: 10_500, ended: true });
  });

  it("never reads another delivery when the provider did not receive this one", async () => {
    // The session host recorded the delivery, and writing it to the provider then failed.
    const later = [
      [user(delivered), 900_000],
      [agent("Another turn's answer."), 900_500, true],
    ] as const;
    expect(await deliveredTurnEnd(transcript(later), 10_000)).toBeNull();
    // Even a line stamped right then is another delivery's when its digest differs.
    const other = envelopeText({
      from: "Arin",
      role: "Researcher",
      message: "@Ciel is the header in seconds?",
      recent: [],
      reason: "mention",
    });
    const soon = [
      [user(other), 10_200],
      [agent("In seconds."), 10_500, true],
    ] as const;
    expect(await deliveredTurnEnd(transcript(soon), 10_000, deliveryDigest(delivered))).toBeNull();
    expect(await deliveredTurnEnd(transcript(soon), 10_000, deliveryDigest(other))).toEqual({
      text: "In seconds.",
      endedAtMs: 10_500,
      ended: true,
    });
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

/** The turns a decoder's answer carries, once a claim it waits for is written. */
async function carriedBy(output: RoomOutput): Promise<RoomDelivery[]> {
  return (await (output.settled ?? output)).deliveries ?? [];
}

/**
 * A host whose resident process can end and start again over the same routing state file. The
 * processes of one test share this test's process ID, so the test says which still run: a
 * process that `end` named has ended.
 */
function host(readTurn: () => Promise<DeliveredTurnEnd | null>) {
  const ended = new Set<string>();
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
      { file, readTurn, alive: (holder) => !ended.has(holder) },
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
    const [delivery] = await carriedBy(
      link.output("d1", "s-elio", said("@Ciel please implement retries.")),
    );
    if (delivery === undefined) throw new Error("The mention made no delivery.");
    link.sent("d2", "s-ciel", delivery.deliveryId, owner(delivery.text));
    await settle();
  };
  return {
    start,
    deliverThenEnd,
    settle,
    notes,
    open: () => kept.receipts.length,
    /** Leaves the open turn claimed by a process that then ended, before it answered. */
    claimThenEnd: async () => {
      const [turn] = kept.receipts;
      if (turn === undefined) throw new Error("No delivered turn is open.");
      const holder = "4242:ended";
      const by = `${holder}:1`;
      await file.update([{ kind: "claim", mentionId: turn.mentionId, atMs: 1, by, holder }], kept);
      return { end: () => void ended.add(holder) };
    },
  };
}

/**
 * A decoder answer that only carries what waits for one. It decodes nothing: decoded output, even
 * an empty delta, means the session's turn runs, and a turn for a busy session waits for it.
 */
const nothing: HostedDecodedEvent[] = [];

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
    const carried = await carriedBy(link.output("d7", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(carried[0]?.text).toContain("Implemented with a 2 s default.");
    // Carried once, and the turn is closed for every later process.
    expect(await carriedBy(link.output("d7", "s-elio", nothing))).toEqual([]);
    await settle();
    expect(open()).toBe(0);
    const later = await start();
    later.opened("d8", "s-elio", true);
    await settle();
    expect(await carriedBy(later.output("d8", "s-elio", nothing))).toEqual([]);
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
    const ended = await carriedBy(link.output("d7", "s-ciel", said("Implemented.")));
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
    await settle();
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
    expect(await carriedBy(link.output("d7", "s-ciel", nothing))).toEqual([]);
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
      await carriedBy(link.output("d7", "s-ciel", [{ kind: "status", event: "turn_finished" }])),
    ).toEqual([]);
    await settle();
    const carried = await carriedBy(link.output("d7", "s-ciel", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  /** Elio mentions Ciel again and the session host writes that delivery to Ciel's session. */
  const deliverAgain = async (link: RoomLink, settle: () => Promise<void>) => {
    link.opened("d6", "s-elio", true);
    await settle();
    const [delivery] = await carriedBy(
      link.output("d6", "s-elio", said("@Ciel one more thing: add a test.")),
    );
    if (delivery === undefined) throw new Error("The mention made no delivery.");
    link.sent("d7", "s-ciel", delivery.deliveryId, owner(delivery.text));
    await settle();
  };

  it("takes the session's next delivery as the end of a turn whose provider marks none", async () => {
    let shown: DeliveredTurnEnd = { text: "Implemented.", ended: false };
    const { start, deliverThenEnd, settle, notes } = host(() => Promise.resolve(shown));
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    // The session host writes a delivery only while no turn runs, so the earlier turn is over,
    // and the transcript then shows the later delivered line.
    shown = { text: "Implemented.", ended: true };
    await deliverAgain(link, settle);
    const carried = await carriedBy(link.output("d6", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain("Implemented.");
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("closes a turn known to be over whose transcript cannot say what it ended with", async () => {
    const { start, deliverThenEnd, settle, notes, open } = host(() => Promise.resolve(null));
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    expect(open()).toBe(1);
    await deliverAgain(link, settle);
    // Only the new delivery's turn is open now.
    expect(open()).toBe(1);
    expect(notes).toEqual([]);
    // What Ciel owed Elio is still owed, so Ciel's next turn answers.
    const ended = await carriedBy(link.output("d7", "s-ciel", said("Test added.")));
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
  });

  it("routes once a turn that a process claimed and then ended before it answered", async () => {
    const { start, deliverThenEnd, claimThenEnd, settle, notes, open } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: true }),
    );
    await deliverThenEnd();
    const claimant = await claimThenEnd();

    // While the claiming process runs, the turn is its to route: another process leaves it.
    const beside = await start();
    beside.opened("d6", "s-elio", true);
    await settle();
    expect(await carriedBy(beside.output("d6", "s-elio", nothing))).toEqual([]);
    expect(open()).toBe(1);

    // It ended between its claim and its answer: the next process takes the claim over.
    claimant.end();
    const link = await start();
    link.opened("d7", "s-elio", true);
    await settle();
    const carried = await carriedBy(link.output("d7", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
    await settle();
    expect(open()).toBe(0);
    // Once: neither process routes it again.
    for (const [process, decoder] of [
      [beside, "d6"],
      [link, "d7"],
    ] as const) {
      process.exited("s-ciel");
      await settle();
      expect(await carriedBy(process.output(decoder, "s-elio", nothing))).toEqual([]);
    }
    expect(notes).toHaveLength(1);
  });

  /** Elio mentions Ciel, the delivery is written, and Ciel says something in the middle of its turn. */
  const midTurn = async (link: RoomLink, settle: () => Promise<void>) => {
    link.opened("d1", "s-elio", true);
    link.opened("d2", "s-ciel", true);
    await settle();
    link.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] = await carriedBy(
      link.output("d1", "s-elio", said("@Ciel please implement retries.")),
    );
    link.sent("d2", "s-ciel", delivery?.deliveryId, owner(delivery?.text ?? ""));
    await settle();
    link.output("d2", "s-ciel", [
      {
        kind: "item",
        content: { kind: "agent_message", text: "Reading the code." },
        createdAtMs: 1,
      },
    ]);
  };
  const notice = "Ciel's session ended in the middle of the turn your mention started";

  it("never routes a message from the middle of a turn whose session's process ended", async () => {
    const { start, settle, notes, open } = host(() =>
      Promise.resolve({ text: "Reading the code.", ended: false }),
    );
    const link = await start();
    await midTurn(link, settle);
    // Ciel's provider process dies: the session host closes its decoder and reports the exit.
    link.closed("d2", "s-ciel");
    link.exited("s-ciel");
    await settle();
    const carried = await carriedBy(link.output("d1", "s-elio", nothing));
    // Elio is told once that the turn was cut off, in Lervo's words, and reads nothing of it.
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain(notice);
    expect(carried[0]?.text).toContain("gave no answer and owes you none now");
    expect(JSON.stringify(carried)).not.toContain("Reading the code.");
    expect(notes).toEqual([]);
    expect(open()).toBe(0);

    // The notice stands in place of the answer: no later turn of Ciel's is taken for it.
    link.exited("s-ciel");
    await settle();
    expect(await carriedBy(link.output("d1", "s-elio", nothing))).toEqual([]);
    link.opened("d3", "s-ciel", true);
    await settle();
    link.sent("d3", "s-ciel", undefined, owner("Carry on."));
    expect(await carriedBy(link.output("d3", "s-ciel", said("All done.")))).toEqual([]);
  });

  it("tells no one when the cut turn was started by an answer, whose sender waits for nothing", async () => {
    const { start, settle, notes, open } = host(() =>
      Promise.resolve({ text: "Thanks, continuing.", ended: false }),
    );
    const link = await start();
    link.opened("d1", "s-elio", true);
    link.opened("d2", "s-ciel", true);
    await settle();
    link.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] = await carriedBy(
      link.output("d1", "s-elio", said("@Ciel please implement retries.")),
    );
    link.sent("d2", "s-ciel", delivery?.deliveryId, owner(delivery?.text ?? ""));
    await settle();
    // Ciel answers; its answer is delivered to Elio's session and starts a turn there.
    const [answer] = await carriedBy(link.output("d2", "s-ciel", said("Implemented.")));
    link.sent("d1", "s-elio", answer?.deliveryId, owner(answer?.text ?? ""));
    await settle();
    link.output("d1", "s-elio", [
      {
        kind: "item",
        content: { kind: "agent_message", text: "Thanks, continuing." },
        createdAtMs: 1,
      },
    ]);
    expect(open()).toBe(1);
    // Elio's process dies in the middle of that turn. A lead's turns are mostly started by
    // answers: before, each agent whose answer the lead worked on was told its mention was cut.
    link.closed("d1", "s-elio");
    link.exited("s-elio");
    await settle();
    expect(await carriedBy(link.output("d2", "s-ciel", nothing))).toEqual([]);
    // The turn is closed all the same, and nothing it said was routed or noted.
    expect(open()).toBe(0);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("routes nothing either when the exit is reported before the decoder closes", async () => {
    const { start, settle, notes } = host(() =>
      Promise.resolve({ text: "Reading the code.", ended: false }),
    );
    const link = await start();
    await midTurn(link, settle);
    // The exit report names no decoder, and the process still follows the turn: it waits.
    link.exited("s-ciel");
    await settle();
    expect(await carriedBy(link.output("d1", "s-elio", nothing))).toEqual([]);
    // The decoder closes: the turn can no longer end here, and is settled as cut off.
    link.closed("d2", "s-ciel");
    await settle();
    const carried = await carriedBy(link.output("d1", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain(notice);
    expect(carried[0]?.text).toContain("Mention @Ciel again to pick it up");
    expect(JSON.stringify(carried)).not.toContain("Reading the code.");
    expect(notes).toEqual([]);
  });

  it("routes nothing when the session's next delivery finds a turn that never closed cut off", async () => {
    let shown: DeliveredTurnEnd = { text: "Reading the code.", ended: false };
    const { start, settle, notes } = host(() => Promise.resolve(shown));
    const link = await start();
    await midTurn(link, settle);
    // Today's session host reports the exit and never closes the decoder.
    link.exited("s-ciel");
    await settle();
    expect(await carriedBy(link.output("d1", "s-elio", nothing))).toEqual([]);
    // The session resumes for its next delivery, and its transcript shows the turn cut: no end
    // mark of its own, where the transcript marks other turns' ends.
    shown = { text: "Reading the code.", ended: true, cut: true };
    const [again] = await carriedBy(link.output("d1", "s-elio", said("@Ciel are you there?")));
    link.opened("d3", "s-ciel", true);
    await settle();
    link.sent("d3", "s-ciel", again?.deliveryId, owner(again?.text ?? ""));
    await settle();
    const carried = await carriedBy(link.output("d1", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(carried[0]?.text).toContain(notice);
    expect(JSON.stringify(carried)).not.toContain("Reading the code.");
    expect(notes).toEqual([]);
  });

  it("leaves a session alone when its earlier decoder closes after a new one opened", async () => {
    const { start, settle, notes } = host(() =>
      Promise.resolve({ text: "Reading the code.", ended: false }),
    );
    const link = await start();
    await midTurn(link, settle);
    // The session resumed: its new decoder opens before the earlier run's decoder closes.
    link.opened("d5", "s-ciel", true);
    await settle();
    link.closed("d2", "s-ciel");
    await settle();
    expect(await carriedBy(link.output("d1", "s-elio", nothing))).toEqual([]);
    // The turn is still followed, and its own end routes it.
    const ended = await carriedBy(link.output("d5", "s-ciel", said("Implemented.")));
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
    await settle();
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("routes a turn its transcript shows ended, though its session's process ended since", async () => {
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: true }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d6", "s-elio", true);
    await settle();
    const carried = await carriedBy(link.output("d6", "s-elio", nothing));
    expect(carried[0]?.text).toContain("Implemented.");
    link.exited("s-ciel");
    await settle();
    expect(await carriedBy(link.output("d6", "s-elio", nothing))).toEqual([]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("goes on with a delivered turn the owner speaks into, and routes its real end", async () => {
    const { start, settle, notes } = host(() =>
      Promise.resolve({ text: "Reading the code.", ended: false }),
    );
    const link = await start();
    link.opened("d1", "s-elio", true);
    link.opened("d2", "s-ciel", true);
    await settle();
    link.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] = await carriedBy(
      link.output("d1", "s-elio", said("@Ciel please implement retries.")),
    );
    link.sent("d2", "s-ciel", delivery?.deliveryId, owner(delivery?.text ?? ""));
    await settle();
    link.output("d2", "s-ciel", [
      {
        kind: "item",
        content: { kind: "agent_message", text: "Reading the code." },
        createdAtMs: 1,
      },
    ]);
    // The session host holds a delivery for the running turn, but not the owner's words.
    link.sent("d2", "s-ciel", undefined, owner("Also add a test."));
    await settle();
    expect(await carriedBy(link.output("d1", "s-elio", nothing))).toEqual([]);
    const atEnd = await carriedBy(link.output("d2", "s-ciel", said("Implemented, with a test.")));
    await settle();
    expect(atEnd.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(atEnd[0]?.text).toContain("Implemented, with a test.");
    expect(notes.map((note) => note.text)).toEqual(["Implemented, with a test."]);
  });
});

describe("two resident processes during a CLI upgrade", () => {
  /** The old process delivers Elio's mention to Ciel and still holds Ciel's running turn. */
  async function upgrading(reading: { now: () => Promise<DeliveredTurnEnd | null> }) {
    const { start, settle, notes } = host(() => reading.now());
    const old = await start();
    old.opened("d1", "s-elio", true);
    old.opened("d2", "s-ciel", true);
    await settle();
    old.sent("d1", "s-elio", undefined, owner("Implement retries."));
    const [delivery] = await carriedBy(
      old.output("d1", "s-elio", said("@Ciel please implement retries.")),
    );
    old.sent("d2", "s-ciel", delivery?.deliveryId, owner(delivery?.text ?? ""));
    await settle();
    return { old, start, settle, notes };
  }
  const running = () => Promise.resolve({ text: "Reading the code.", ended: false });
  const marked = () => Promise.resolve({ text: "Implemented.", ended: true });

  it("routes a turn once when the new process reads it back before the old one sees its end", async () => {
    // The claim under the file's lock decides: whichever process claims second skips the turn.
    const reading = { now: marked };
    const { old, start, settle, notes } = await upgrading(reading);
    const current = await start();
    current.opened("d9", "s-elio", true);
    await settle();
    const fromNew = await carriedBy(current.output("d9", "s-elio", nothing));
    const fromOld = await carriedBy(old.output("d2", "s-ciel", said("Implemented.")));
    await settle();
    expect([...fromNew, ...fromOld].map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  it("leaves it too when a decoder that names no session decodes a turn's end", async () => {
    const reading = { now: running };
    const { old, start, settle, notes } = await upgrading(reading);
    const current = await start();
    current.opened("d9", "s-elio", true);
    await settle();
    reading.now = marked;
    current.output("d-unnamed", undefined, [{ kind: "status", event: "turn_finished" }]);
    await settle();
    const fromNew = await carriedBy(current.output("d9", "s-elio", nothing));
    const fromOld = await carriedBy(old.output("d2", "s-ciel", said("Implemented.")));
    await settle();
    expect(fromNew.length + fromOld.length).toBe(1);
    expect(notes).toHaveLength(1);
  });

  it("takes the turn up when its decoder moves to the new process, which then follows it", async () => {
    const reading = { now: running };
    const { old, start, settle, notes } = await upgrading(reading);
    const current = await start();
    // The old process ended, and the decoder opened again on the new one mid-turn.
    current.opened("d9", "s-ciel", true);
    await settle();
    const ended = await carriedBy(current.output("d9", "s-ciel", said("Implemented.")));
    expect(ended.map((item) => item.agentId)).toEqual(["agt_elio"]);
    await settle();
    // The old process, were it still to see an end, repeats nothing once it read the state.
    old.sent("d1", "s-elio", undefined, owner("Thanks."));
    await settle();
    expect(await carriedBy(old.output("d2", "s-ciel", said("Implemented.")))).toEqual([]);
    expect(notes).toHaveLength(1);
  });
});

import type { HostedDecodedEvent, HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import type { ConversationNote } from "../src/conversation-notes.js";
import { deliveryDigest, envelopeText, PAUSED_SUMMARY } from "../src/room-envelope.js";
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
    expect(end).toEqual({ text: "Implemented.", ended: true });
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
      ended: false,
    });
    expect(
      await deliveredTurnEnd(
        transcript([...spoken, [agent("All done."), 30_000, true] as const]),
        10_000,
      ),
    ).toEqual({ text: "All done.", ended: true });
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

  it("reads the paused exchange's summary turn by its own line", async () => {
    const end = await deliveredTurnEnd(
      transcript([
        [user(PAUSED_SUMMARY), 10_000],
        [agent("Summary for the owner."), 10_500, true],
        [user(delivered), 900_000],
        [agent("Implemented with a 2 s default. @Elio please review."), 900_500, true],
      ]),
      10_000,
    );
    expect(end).toEqual({ text: "Summary for the owner.", ended: true });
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
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: false }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d7", "s-ciel", true);
    await settle();
    // The session host writes a delivery only while no turn runs, so the earlier turn is over.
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

  it("reads a turn back when its session's process ended, whatever the transcript marks", async () => {
    const { start, deliverThenEnd, settle, notes } = host(() =>
      Promise.resolve({ text: "Implemented.", ended: false }),
    );
    await deliverThenEnd();
    const link = await start();
    link.opened("d6", "s-elio", true);
    await settle();
    expect(await carriedBy(link.output("d6", "s-elio", nothing))).toEqual([]);
    // The session host reports the exit: no turn of that session runs any more.
    link.exited("s-ciel");
    await settle();
    const carried = await carriedBy(link.output("d6", "s-elio", nothing));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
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

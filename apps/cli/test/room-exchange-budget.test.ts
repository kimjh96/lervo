import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { deliveryDigest } from "../src/room-envelope.js";
import type { RoomEvent } from "../src/room-events.js";
import { roomExchangeAttentionItems } from "../src/room-exchange-attention.js";
import { HELD_PER_SESSION } from "../src/room-held.js";
import type { ProgressEvidence } from "../src/room-progress-evidence.js";
import { LOOP_STREAK } from "../src/room-exchange-budget.js";
import {
  EXCHANGE_DEPTH,
  EXCHANGE_LIMIT,
  EXCHANGE_WINDOW_MS,
  RoomRouter,
  type RoomContext,
  type RoomDelivery,
} from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";

const NAMES = ["yuna", "noel", "orin", "haru", "eren"] as const;
type Name = (typeof NAMES)[number];
const ROLES: Record<Name, string> = {
  yuna: "Product Owner",
  noel: "Core Engineer",
  orin: "Adversarial Reviewer",
  haru: "Core Engineer",
  eren: "ADE Engineer",
};
const id = (name: Name) => `agt_${name}`;
const display = (name: Name) => name[0]!.toUpperCase() + name.slice(1);
const team = NAMES.map((name) => ({
  agentId: id(name),
  displayName: display(name),
  roleName: ROLES[name],
}));

function context(name: Name): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId: id(name),
    leadAgentId: id("yuna"),
    team,
    sessions: new Map(NAMES.map((other) => [id(other), `s-${other}`])),
  };
}

/** A turn's decoded output; `ran` is a shell command it ran, as the provider's adapter passes it. */
function said(text: string, ran?: string): HostedDecodedEvent[] {
  return [
    { kind: "status", event: "turn_started" },
    ...(ran === undefined
      ? []
      : [
          {
            kind: "item" as const,
            content: {
              kind: "tool_activity" as const,
              name: "Bash",
              status: "succeeded" as const,
              calls: 1,
              call: { kind: "shell" as const, command: ran },
            },
            createdAtMs: 1,
          },
        ]),
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

const notices = (events: readonly HostedDecodedEvent[]) =>
  events.flatMap((event) =>
    event.kind === "item" && event.content.kind === "lervo_notice" ? [event.content] : [],
  );

/** A host whose resident process can end and start again over one routing state file. */
function host() {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const file: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  const clock = { now: 1_000_000_000 };
  let next = 0;
  const recorded: RoomEvent[] = [];
  /** When each agent last made progress; absent agents made none. */
  const progress = new Map<string, number>();
  const evidence: ProgressEvidence = (query) =>
    Promise.resolve({
      agents: new Map(
        query.agents.flatMap((agent) => {
          const at = progress.get(agent.agentId);
          return at === undefined ? [] : [[agent.agentId, at] as const];
        }),
      ),
      planItems: new Map(),
      unread: [],
    });
  /** The senders' transcripts, as the held read-back finds a message by its digest. */
  const transcripts = new Map<string, string>();
  // Each process's holder is another's dead one, as after a restart.
  const start = async (readable = true) => {
    const routing = new RoomRoutingStore(
      () => clock.now,
      file,
      undefined,
      () => false,
    );
    await routing.sync();
    const room = new RoomRouter(
      () => clock.now,
      () => `dlv_${++next}`,
      (_root, events) => void recorded.push(...events),
      () => undefined,
      routing,
      {
        evidence,
        // Each session's transcript holds only what that session said.
        readHeld: (session, digest) =>
          Promise.resolve(readable ? (transcripts.get(`${session}\u0000${digest}`) ?? null) : null),
      },
    );
    for (const name of NAMES) room.know(`s-${name}`, context(name));
    return { room, routing };
  };
  /** One turn of `name`: started by `startedBy`'s delivery, or by nothing (an owner-less turn). */
  const turn = async (
    room: RoomRouter,
    name: Name,
    text: string,
    startedBy?: string,
    session = `s-${name}`,
    ran?: string,
  ): Promise<{ events: HostedDecodedEvent[]; deliveries: RoomDelivery[] }> => {
    transcripts.set(`${session}\u0000${deliveryDigest(text)}`, text);
    room.sent(session, startedBy, []);
    const routed = room.observe(session, said(text, ran));
    const later = await Promise.all(routed.later);
    return {
      events: [...routed.events, ...later.flatMap((item) => item.events)],
      deliveries: [...routed.deliveries, ...later.flatMap((item) => item.deliveries)],
    };
  };
  return { start, turn, clock, recorded, progress, transcripts, state: () => kept };
}

/** Fills the window with deliveries from Noel to Haru, each a fresh chain an event woke. */
async function fillWindow(
  h: ReturnType<typeof host>,
  room: RoomRouter,
  routing: RoomRoutingStore,
  count = EXCHANGE_LIMIT,
) {
  for (let index = 0; index < count; index += 1) {
    const wake = `wake_${index}`;
    routing.made({ deliveryId: wake, depth: 0, from: "Lervo", wake: true });
    const out = await h.turn(room, "noel", `@Haru update ${index}`, wake);
    expect(out.deliveries.map((item) => item.agentId)).toEqual([id("haru")]);
  }
}

describe("the exchange budget holds instead of dropping", () => {
  it("holds the 49th delivery, then releases it once the window slides, without anyone speaking", async () => {
    const h = host();
    const { room, routing } = await h.start();
    await fillWindow(h, room, routing);
    routing.made({ deliveryId: "wake_last", depth: 0, from: "Lervo", wake: true });
    const over = await h.turn(room, "noel", "@Haru one more: rebase on main", "wake_last");
    expect(over.deliveries).toEqual([]);
    expect(notices(over.events)).toContainEqual(
      expect.objectContaining({
        code: "room_exchange_held",
        parameters: { waiting: 1, agent: "Haru", reason: "window" },
      }),
    );
    // The mention is recorded and its answer owed while it waits.
    expect(routing.owedBy("wsp_1", id("haru"))).toContain(id("noel"));
    expect(h.recorded.filter((event) => event.type === "room.mention.recorded")).toHaveLength(
      EXCHANGE_LIMIT + 1,
    );
    expect(await room.releaseDue()).toEqual([]);

    h.clock.now += EXCHANGE_WINDOW_MS;
    const released = await room.releaseDue();
    expect(released.map((item) => [item.agentId, item.sessionId])).toEqual([
      [id("haru"), "s-haru"],
    ]);
    expect(released[0]?.text).toContain("[Lervo room] From Noel (Core Engineer):\n@Haru one more");
    expect(released[0]?.text).toContain("Held 10 min.");
    expect(released[0]?.text).toContain("1 message was held at the exchange budget and comes now.");
    expect(routing.heldPending()).toEqual([]);
    expect(h.recorded).toContainEqual(
      expect.objectContaining({
        type: "room.exchange.released",
        payload: expect.objectContaining({ toAgentId: id("haru"), trigger: "window" }),
      }),
    );
  });

  it("keeps a mention made over the budget across a restart and delivers it in the batch", async () => {
    const h = host();
    const first = await h.start();
    await fillWindow(h, first.room, first.routing);
    first.routing.made({ deliveryId: "wake_last", depth: 0, from: "Lervo", wake: true });
    await h.turn(first.room, "noel", "@Haru hold the merge of #912", "wake_last");
    await first.routing.sync();

    // The process ends; the next one reads the held mention from the routing state and its text
    // from Noel's transcript.
    const second = await h.start();
    await second.room.restoreHeld();
    expect(second.routing.heldPending().map((item) => item.heldFor?.agentId)).toEqual([id("haru")]);
    h.clock.now += EXCHANGE_WINDOW_MS;
    const released = await second.room.releaseDue();
    expect(released).toHaveLength(1);
    expect(released[0]?.text).toContain("From Noel (Core Engineer):\n@Haru hold the merge of #912");
    // It waited ten minutes and a restart, and still shows when Noel sent it (#734).
    const sent = new Date(h.clock.now - EXCHANGE_WINDOW_MS).toISOString().slice(11, 19);
    expect(released[0]?.text).toContain(`the message above was sent at ${sent}Z`);
    // Haru's turn on the batch answers Noel.
    second.room.sent("s-haru", released[0]?.deliveryId, []);
    const answered = second.room.observe("s-haru", said("Holding #912."));
    const later = await Promise.all(answered.later);
    expect(
      [...answered.deliveries, ...later.flatMap((item) => item.deliveries)].map(
        (item) => item.agentId,
      ),
    ).toEqual([id("noel")]);
  });

  it("reads a held message back from the session that spoke it, when its sender has two", async () => {
    const h = host();
    const first = await h.start();
    await fillWindow(h, first.room, first.routing);
    // Noel has a second session here, and the older one is the last on record: the message is
    // in the transcript of the one that spoke.
    const twoSessions = (name: Name): RoomContext => ({
      ...context(name),
      agentSessions: new Map([[id("noel"), ["s-noel-b", "s-noel"]]]),
    });
    first.room.know("s-noel-b", twoSessions("noel"));
    // Noel's other session runs a turn, so guessing the sender's session would pick it.
    first.room.sent("s-noel", undefined, []);
    first.routing.made({ deliveryId: "wake_b", depth: 0, from: "Lervo", wake: true });
    await h.turn(first.room, "noel", "@Haru the second session's request", "wake_b", "s-noel-b");
    expect(first.routing.heldPending()[0]?.heldFor?.fromSessionId).toBe("s-noel-b");
    await first.routing.sync();

    const second = await h.start();
    await second.room.restoreHeld();
    h.clock.now += EXCHANGE_WINDOW_MS;
    const [batch] = await second.room.releaseDue();
    expect(batch?.text).toContain("From Noel (Core Engineer):\n@Haru the second session's request");
    expect(h.recorded.some((event) => event.type === "room.mention.failed")).toBe(false);
  });

  it("tells the recipient, naming the sender, when a held message cannot be read back", async () => {
    const h = host();
    const first = await h.start();
    await fillWindow(h, first.room, first.routing);
    first.routing.made({ deliveryId: "wake_last", depth: 0, from: "Lervo", wake: true });
    await h.turn(first.room, "noel", "@Haru the release is blocked", "wake_last");
    await first.routing.sync();
    const second = await h.start(false);
    await second.room.restoreHeld();
    h.clock.now += EXCHANGE_WINDOW_MS;
    const released = await second.room.releaseDue();
    expect(released).toHaveLength(1);
    // Lervo's line goes in the message's place, in the contract's words, and its mention fails.
    expect(released[0]?.text).toMatch(
      /Lervo restarted and could not read back Noel's message sent at \d\d:\d\d:\d\dZ\. Ask Noel for it if you need it\./u,
    );
    expect(h.recorded).toContainEqual(
      expect.objectContaining({
        type: "room.mention.failed",
        payload: expect.objectContaining({ code: "held_text_unreadable" }),
      }),
    );
  });

  it("sends Lervo's line once, never the sender's words under it, when a later restart can read the transcript", async () => {
    const h = host();
    const first = await h.start();
    await fillWindow(h, first.room, first.routing);
    first.routing.made({ deliveryId: "wake_last", depth: 0, from: "Lervo", wake: true });
    await h.turn(first.room, "noel", "@Haru the real words", "wake_last");
    await first.routing.sync();
    // The second process cannot read the transcript, so Lervo's line takes the message's place.
    const second = await h.start(false);
    await second.room.restoreHeld();
    await second.routing.sync();
    // The third can, yet the line stays Lervo's own and its mention does not fail again.
    const third = await h.start(true);
    await third.room.restoreHeld();
    h.clock.now += EXCHANGE_WINDOW_MS;
    const released = await third.room.releaseDue();
    expect(released).toHaveLength(1);
    expect(released[0]?.text).toContain("[Lervo room] From Lervo (Coordination):");
    expect(released[0]?.text).toContain(
      "Lervo restarted and could not read back Noel's message sent at",
    );
    expect(released[0]?.text).not.toContain("the real words");
    // No Lervo envelope anywhere carries the sender's words.
    for (const delivery of released)
      expect(
        delivery.text.startsWith("[Lervo room] From Lervo (") &&
          delivery.text.includes("the real words"),
      ).toBe(false);
    expect(
      h.recorded.filter(
        (event) =>
          event.type === "room.mention.failed" && event.payload.code === "held_text_unreadable",
      ),
    ).toHaveLength(1);
    expect(await third.room.releaseDue()).toEqual([]);
  });

  it("merges a recipient's oldest held messages into a count at the bound, and never drops one", async () => {
    const h = host();
    const { room, routing } = await h.start();
    await fillWindow(h, room, routing);
    for (let index = 0; index < HELD_PER_SESSION + 6; index += 1) {
      routing.made({ deliveryId: `over_${index}`, depth: 0, from: "Lervo", wake: true });
      await h.turn(room, "noel", `@Haru held ${index}`, `over_${index}`);
    }
    expect(routing.heldPending()).toHaveLength(HELD_PER_SESSION);
    expect(routing.counted("wsp_1", id("haru"))).toMatchObject({ count: 6, senders: ["Noel"] });
    expect(
      h.recorded.some(
        (event) => event.type === "room.exchange.held" && event.payload.coalesced === true,
      ),
    ).toBe(true);
    h.clock.now += EXCHANGE_WINDOW_MS;
    const [batch] = await room.releaseDue();
    expect(batch?.text).toContain(`@Haru held ${HELD_PER_SESSION + 5}`);
    expect(batch?.text).toContain("And 6 older messages from Noel were held and only counted.");
    expect(routing.counted("wsp_1", id("haru"))).toBeUndefined();
  });

  it("releases one batch per recipient, newest first, each marked with how long it was held", async () => {
    const h = host();
    const { room, routing } = await h.start();
    await fillWindow(h, room, routing);
    const hold = async (text: string, startedAt: number) => {
      h.clock.now = startedAt;
      routing.made({ deliveryId: `w_${text}`, depth: 0, from: "Lervo", wake: true });
      await h.turn(room, "noel", text, `w_${text}`);
    };
    const base = h.clock.now;
    await hold("@Haru first request", base);
    await hold("@Eren please check the line", base + 60_000);
    await hold("@Haru second request supersedes the first", base + 120_000);
    h.clock.now = base + EXCHANGE_WINDOW_MS + 180_000;
    const released = await room.releaseDue();
    expect(released.map((item) => item.agentId).toSorted()).toEqual([id("eren"), id("haru")]);
    const haru = released.find((item) => item.agentId === id("haru"))?.text ?? "";
    expect(haru.indexOf("second request")).toBeLessThan(haru.indexOf("first request"));
    expect(haru).toContain("Held 11 min.");
    expect(haru).toContain("Held 13 min.");
  });
});

describe("loop detection per conversation", () => {
  it("stops a three-agent acknowledgement loop while two committing agents keep flowing", async () => {
    const h = host();
    const { room, routing } = await h.start();
    const loop: [Name, Name][] = [
      ["yuna", "noel"],
      ["noel", "orin"],
      ["orin", "yuna"],
    ];
    let stopped: { events: HostedDecodedEvent[]; deliveries: RoomDelivery[] } | undefined;
    const last: Partial<Record<Name, string | undefined>> = {};
    for (let round = 0; round < LOOP_STREAK && stopped === undefined; round += 1) {
      const [from, to] = loop[round % loop.length]!;
      h.clock.now += 1_000;
      const acked = await h.turn(room, from, `@${display(to)} acknowledged #912`, last[from]);
      if (notices(acked.events).some((notice) => notice.code === "room_paused")) stopped = acked;
      else last[to] = acked.deliveries[0]?.deliveryId;
      // Haru and Eren commit in between, in the same conversation.
      const [worker, other] =
        round % 2 === 0 ? (["haru", "eren"] as const) : (["eren", "haru"] as const);
      h.clock.now += 1_000;
      h.progress.set(id(worker), h.clock.now);
      const working = await h.turn(room, worker, `@${display(other)} pushed the fix`, last[worker]);
      expect(working.deliveries.map((item) => item.agentId)).toEqual([id(other)]);
      last[other] = working.deliveries[0]?.deliveryId;
      h.progress.set(id(other), h.clock.now + 1);
    }
    expect(stopped).toBeDefined();
    const paused = notices(stopped!.events).find((notice) => notice.code === "room_paused");
    expect(paused?.parameters).toMatchObject({
      reason: "loop",
      limit: LOOP_STREAK,
      agents: "Yuna, Noel, Orin",
      decider: "Yuna",
    });
    // One summary turn, to the product owner, naming every agent, the anchor, and the last turns.
    expect(stopped!.deliveries.map((item) => item.agentId)).toEqual([id("yuna")]);
    const summary = stopped!.deliveries[0]?.text ?? "";
    expect(summary).toContain("[Lervo room] From Lervo (Coordination):");
    expect(summary).toContain("Yuna, Noel, Orin wrote back and forth in 6 turns");
    expect(summary).toContain("They are stuck on: #912.");
    expect(summary).toContain('- Orin: "@Yuna acknowledged #912"');
    expect(summary).toContain("lervo: resume exchange");
    expect(routing.stopOf("wsp_1")?.agents).toEqual([id("yuna"), id("noel"), id("orin")]);

    // The loop's own deliveries wait, Noel's answer to Yuna among them; the committing agents' go
    // on.
    const heldAck = await h.turn(room, "noel", "@Orin acknowledged again", last.noel);
    expect(heldAck.deliveries).toEqual([]);
    expect(notices(heldAck.events)).toContainEqual(
      expect.objectContaining({
        code: "room_exchange_held",
        parameters: expect.objectContaining({ reason: "loop" }),
      }),
    );
    h.progress.set(id("haru"), h.clock.now + 5_000);
    h.clock.now += 5_000;
    const still = await h.turn(room, "haru", "@Eren merged #913", last.haru);
    expect(still.deliveries.map((item) => item.agentId)).toEqual([id("eren")]);
    expect(await room.releaseDue()).toEqual([]);

    // The product owner decides in its one turn and resumes the loop.
    const resumed = await h.turn(
      room,
      "yuna",
      "Noel owns #912; Orin reviews once it is pushed.\nlervo: resume exchange\n@Noel go ahead.",
      stopped!.deliveries[0]?.deliveryId,
    );
    expect(notices(resumed.events)).toContainEqual(
      expect.objectContaining({
        code: "room_exchange_resumed",
        parameters: { by: "Yuna", released: 3 },
      }),
    );
    // Her mention of Noel goes now, and what the loop held for her comes as her batch at once.
    expect(resumed.deliveries.map((item) => item.agentId).toSorted()).toEqual([
      id("noel"),
      id("yuna"),
    ]);
    expect(routing.stopOf("wsp_1")).toBeUndefined();
    const released = await room.releaseDue();
    // Orin's answer to Noel, and Noel's mention of Orin, each go as one batch.
    expect(released.map((item) => item.agentId).toSorted()).toEqual([id("noel"), id("orin")]);
    expect(released[0]?.text).toContain("held while their loop was stopped and comes now.");
    expect(h.recorded).toContainEqual(
      expect.objectContaining({
        type: "room.exchange.released",
        payload: expect.objectContaining({ toAgentId: null, trigger: "resume" }),
      }),
    );
  });

  it("ignores the resume line from an agent that is not the loop's decider", async () => {
    const h = host();
    const { room, routing } = await h.start();
    let last: string | undefined;
    let stop: RoomDelivery[] = [];
    for (let round = 0; round < LOOP_STREAK; round += 1) {
      const [from, to] =
        round % 2 === 0 ? (["noel", "orin"] as const) : (["orin", "noel"] as const);
      const out = await h.turn(room, from, `@${display(to)} ok`, last);
      last = out.deliveries[0]?.deliveryId;
      if (routing.stopOf("wsp_1") !== undefined) stop = out.deliveries;
    }
    expect(stop.map((item) => item.agentId)).toEqual([id("yuna")]);
    const out = await h.turn(room, "noel", "lervo: resume exchange\n@Orin go", undefined);
    expect(out.deliveries).toEqual([]);
    expect(routing.stopOf("wsp_1")).toBeDefined();
  });
});

describe("turns Lervo cannot judge", () => {
  it("never counts a turn this process did not see begin", async () => {
    const h = host();
    const { room } = await h.start();
    for (let index = 0; index < 2 * LOOP_STREAK; index += 1) {
      const [from, to]: [Name, Name] = index % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      h.clock.now += 1_000;
      const routed = room.observe(`s-${from}`, said(`@${display(to)} ok`).slice(1));
      const later = await Promise.all(routed.later);
      const events = [...routed.events, ...later.flatMap((item) => item.events)];
      expect(notices(events).some((notice) => notice.code === "room_paused")).toBe(false);
    }
  });

  it("stops a loop whose provider hides its calls, and says what it could not see", async () => {
    const h = host();
    const { room } = await h.start();
    let summary = "";
    for (let index = 0; index < LOOP_STREAK; index += 1) {
      const [from, to]: [Name, Name] = index % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      h.clock.now += 1_000;
      const hidden: HostedDecodedEvent = {
        kind: "item",
        content: { kind: "tool_activity", name: "run", status: "succeeded", calls: 1 },
        createdAtMs: 1,
      };
      const [started, ...rest] = said(`@${display(to)} ok`);
      room.sent(`s-${from}`, undefined, []);
      const routed = room.observe(`s-${from}`, [started!, hidden, ...rest]);
      const later = await Promise.all(routed.later);
      const out = [...routed.deliveries, ...later.flatMap((item) => item.deliveries)];
      summary += out.find((item) => item.text.includes("Lervo stopped a loop"))?.text ?? "";
    }
    expect(summary).toContain(
      "Lervo could not read what Noel's calls did, what Haru's calls did, so those counted as no progress.",
    );
  });
});

describe("depth resets", () => {
  /** A chain of `hops` deliveries between `a` and `b`, each turn commenting somewhere new. */
  async function chain(
    h: ReturnType<typeof host>,
    room: RoomRouter,
    a: Name,
    b: Name,
    hops: number,
    startedBy?: string,
  ): Promise<{ last: string | undefined; paused: boolean; speaker: Name }> {
    let last = startedBy;
    let speaker = a;
    for (let hop = 0; hop < hops; hop += 1) {
      const to = speaker === a ? b : a;
      h.clock.now += 1_000;
      const ran = `gh pr comment ${h.clock.now / 1_000} --body-file note.md`;
      const out = await h.turn(room, speaker, `@${display(to)} step ${hop}`, last, undefined, ran);
      if (notices(out.events).some((notice) => notice.code === "room_paused"))
        return { last, paused: true, speaker };
      last = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId;
      speaker = to;
    }
    return { last, paused: false, speaker };
  }

  it("stops a chain past the depth bound even when a product owner's turns are in it", async () => {
    const h = host();
    const { room, routing } = await h.start();
    expect((await chain(h, room, "yuna", "noel", EXCHANGE_DEPTH + 1)).paused).toBe(true);
    expect(routing.stopOf("wsp_1")?.reason).toBe("depth");
  });

  it("starts depth again at the owner's turn", async () => {
    const h = host();
    const { room } = await h.start();
    const first = await chain(h, room, "noel", "haru", EXCHANGE_DEPTH - 4);
    room.sent(`s-${first.speaker}`, undefined, [
      { kind: "item", content: { kind: "user_message", text: "Keep going." }, createdAtMs: 1 },
    ]);
    expect((await chain(h, room, first.speaker, "orin", EXCHANGE_DEPTH - 4)).paused).toBe(false);
  });

  it("starts depth again at an event wake", async () => {
    const h = host();
    const { room, routing } = await h.start();
    const first = await chain(h, room, "noel", "haru", EXCHANGE_DEPTH - 4);
    routing.made({ deliveryId: "wake_ci", depth: 0, from: "Lervo", wake: true });
    expect(
      (await chain(h, room, first.speaker, "orin", EXCHANGE_DEPTH - 4, "wake_ci")).paused,
    ).toBe(false);
  });

  it("starts depth again at the decider's explicit resume", async () => {
    const h = host();
    const { room, routing } = await h.start();
    expect((await chain(h, room, "noel", "haru", EXCHANGE_DEPTH + 1)).paused).toBe(true);
    const resumed = await h.turn(room, "yuna", "lervo: resume exchange\n@Noel continue.");
    const next = resumed.deliveries.find((item) => item.agentId === id("noel"))?.deliveryId;
    expect(next).toBeDefined();
    expect(routing.stopOf("wsp_1")).toBeUndefined();
    expect((await chain(h, room, "noel", "haru", EXCHANGE_DEPTH - 2, next)).paused).toBe(false);
  });

  /** A chain that only talks but looks something new up each turn, one turn every ten minutes. */
  async function talk(h: ReturnType<typeof host>, room: RoomRouter, hops: number) {
    let last: string | undefined;
    for (let hop = 0; hop < hops; hop += 1) {
      const [from, to]: [Name, Name] = hop % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      h.clock.now += 10 * 60_000;
      const out = await h.turn(
        room,
        from,
        `@${display(to)} so ${hop}`,
        last,
        undefined,
        `ls ${hop}`,
      );
      if (notices(out.events).some((notice) => notice.code === "room_paused")) return hop;
      last = out.deliveries[0]?.deliveryId;
    }
    return null;
  }

  it("stops talk past the depth, however slow, and goes on past it when work was finished", async () => {
    const talking = host();
    expect(await talk(talking, (await talking.start()).room, EXCHANGE_DEPTH + 6)).toBe(
      EXCHANGE_DEPTH,
    );
    const working = host();
    const { room, routing } = await working.start();
    let last: string | undefined;
    for (let hop = 0; hop < 3 * EXCHANGE_DEPTH; hop += 1) {
      const [from, to]: [Name, Name] = hop % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      working.clock.now += 60_000;
      // Noel commits in its turn, before the message that reports it; Haru only reviews.
      if (from === "noel") working.progress.set(id("noel"), working.clock.now);
      const out = await working.turn(room, from, `@${display(to)} slice ${hop}`, last);
      last = out.deliveries[0]?.deliveryId;
      expect(last, `hop ${hop}`).toBeDefined();
    }
    expect(routing.stopsOf("wsp_1")).toEqual([]);
  });

  it("keeps the depth and the count through a wake that talk made", async () => {
    const h = host();
    const { room, routing } = await h.start();
    let woken: string | undefined;
    let stopped: number | null = null;
    for (let turn = 0; turn < LOOP_STREAK + 2 && stopped === null; turn += 1) {
      const [from, to]: [Name, Name] = turn % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      h.clock.now += 1_000;
      const out = await h.turn(room, from, `@${display(to)} commented`, woken);
      if (notices(out.events).some((notice) => notice.code === "room_paused")) stopped = turn;
      // A comment wakes the next speaker: its chain goes on from the depth it had.
      const depth = room.depthOf(`s-${to}`);
      woken = `talk_${turn}`;
      routing.made({ deliveryId: woken, depth, from: "Lervo" });
    }
    expect(stopped).toBe(LOOP_STREAK - 1);
    // An event the agents did not make by talking starts the count again.
    const other = host();
    const second = await other.start();
    for (let turn = 0; turn < 3 * LOOP_STREAK; turn += 1) {
      const [from, to]: [Name, Name] = turn % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      other.clock.now += 1_000;
      const wake = `ci_${turn}`;
      second.routing.made({ deliveryId: wake, depth: 0, from: "Lervo", wake: true });
      const out = await other.turn(second.room, from, `@${display(to)} CI finished`, wake);
      expect(notices(out.events).some((notice) => notice.code === "room_paused")).toBe(false);
    }
  });

  it("holds only the chain's own agents when a chain ends by depth", async () => {
    const h = host();
    const { room, routing } = await h.start();
    await h.turn(room, "orin", "@Eren one question");
    await talk(h, room, EXCHANGE_DEPTH + 1);
    expect(routing.stopOf("wsp_1")?.agents.toSorted()).toEqual([id("haru"), id("noel")]);
  });

  it("keeps work flowing for an hour without an owner turn", async () => {
    const h = host();
    const { room, routing } = await h.start();
    const end = h.clock.now + 60 * 60_000;
    let last: string | undefined;
    let speaker: Name = "noel";
    let delivered = 0;
    while (h.clock.now < end) {
      const to: Name = speaker === "noel" ? "haru" : "noel";
      h.clock.now += 2 * 60_000;
      for (const name of NAMES) h.progress.set(id(name), h.clock.now);
      const out = await h.turn(room, speaker, `@${display(to)} next slice`, last);
      const summary = out.deliveries.find((item) => item.text.includes("Lervo stopped a loop"));
      if (summary !== undefined) {
        // The product owner decides without the owner, and the held mention goes out.
        const resumed = await h.turn(
          room,
          "yuna",
          `lervo: resume exchange\n@${display(to)} carry on.`,
          summary.deliveryId,
        );
        // Her mention goes now; what the loop held for her comes as her batch.
        expect(resumed.deliveries.map((item) => item.agentId)).toContain(id(to));
        const released = await room.releaseDue();
        last = released.find((item) => item.agentId === id(to))?.deliveryId;
      } else last = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId;
      expect(last).toBeDefined();
      delivered += 1;
      speaker = to;
    }
    expect(delivered).toBe(30);
    expect(routing.heldPending()).toEqual([]);
  });
});

describe("review probes (Orin, #943)", () => {
  const paused = (out: { events: HostedDecodedEvent[] }) =>
    notices(out.events).some((notice) => notice.code === "room_paused");

  /** A loop of acknowledgements between `a` and `b` until it stops; answers the last deliveries. */
  async function ackLoop(h: ReturnType<typeof host>, room: RoomRouter, a: Name, b: Name) {
    const last: Partial<Record<Name, string | undefined>> = {};
    for (let index = 0; index < LOOP_STREAK; index += 1) {
      const [from, to] = index % 2 === 0 ? [a, b] : [b, a];
      h.clock.now += 1_000;
      const out = await h.turn(room, from, `@${display(to)} ack ${index}`, last[from]);
      last[to] = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId ?? last[to];
    }
    return last;
  }

  it("P1: a depth stop's held batch starts at depth 0 after the resume, so it never re-stops", async () => {
    const h = host();
    const { room, routing } = await h.start();
    let last: string | undefined;
    let speaker: Name = "noel";
    for (let hop = 0; hop < EXCHANGE_DEPTH + 1; hop += 1) {
      const to: Name = speaker === "noel" ? "haru" : "noel";
      h.clock.now += 1_000;
      const ran = `gh pr comment ${hop + 1} --body-file note.md`;
      const out = await h.turn(room, speaker, `@${display(to)} step ${hop}`, last, undefined, ran);
      if (paused(out)) break;
      last = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId;
      speaker = to;
    }
    expect(routing.stopOf("wsp_1")?.reason).toBe("depth");
    await h.turn(room, "yuna", "lervo: resume exchange\n@Noel continue.");
    const [batch] = await room.releaseDue();
    expect(routing.pending(batch!.deliveryId)?.depth).toBe(0);
    const who = NAMES.find((name) => id(name) === batch!.agentId)!;
    h.clock.now += 1_000;
    for (const name of NAMES) h.progress.set(id(name), h.clock.now);
    const reply = await h.turn(room, who, "@Noel answering the held one", batch!.deliveryId);
    expect(paused(reply)).toBe(false);
  });

  it("P2: a second loop keeps its own stop, committing agents never join one, and nothing goes out without its decision", async () => {
    const h = host();
    const { room, routing } = await h.start();
    const last = await ackLoop(h, room, "noel", "haru");
    const first = routing.stopsOf("wsp_1");
    expect(first.map((stop) => stop.agents)).toEqual([[id("noel"), id("haru")]]);
    let stopped = false;
    for (let index = 0; index < LOOP_STREAK + 2; index += 1) {
      const [from, to]: [Name, Name] = index % 2 === 0 ? ["orin", "eren"] : ["eren", "orin"];
      h.clock.now += 1_000;
      h.progress.set(id(from), h.clock.now);
      h.progress.set(id(to), h.clock.now);
      const out = await h.turn(room, from, `@${display(to)} pushed ${index}`, last[from]);
      last[to] = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId ?? last[to];
      stopped ||= paused(out);
    }
    expect(stopped).toBe(false);
    expect(routing.stopsOf("wsp_1").map((stop) => stop.loopId)).toEqual(
      first.map((stop) => stop.loopId),
    );
    expect(await room.releaseDue()).toEqual([]);
    // A second acknowledgement loop stops on its own, and the first still waits.
    await ackLoop(h, room, "orin", "eren");
    expect(routing.stopsOf("wsp_1").map((stop) => stop.agents)).toEqual([
      [id("noel"), id("haru")],
      [id("orin"), id("eren")],
    ]);
    expect(await room.releaseDue()).toEqual([]);
  });

  it("P3: a turn that pushed and mentions three agents is checked for evidence, and nobody stops", async () => {
    const h = host();
    const { room, routing } = await h.start();
    const last: Partial<Record<Name, string | undefined>> = {};
    for (let index = 0; index < LOOP_STREAK - 3; index += 1) {
      const [from, to]: [Name, Name] = index % 2 === 0 ? ["noel", "haru"] : ["haru", "noel"];
      h.clock.now += 1_000;
      const out = await h.turn(room, from, `@${display(to)} q ${index}`, last[from]);
      last[to] = out.deliveries.find((item) => item.agentId === id(to))?.deliveryId;
    }
    h.clock.now += 1_000;
    h.progress.set(id("haru"), h.clock.now);
    const out = await h.turn(
      room,
      "haru",
      "@Noel @Orin @Eren pushed the fix, please look",
      last.haru,
    );
    expect(paused(out)).toBe(false);
    expect(routing.stopsOf("wsp_1")).toEqual([]);
    expect(out.deliveries.map((item) => item.agentId).toSorted()).toEqual([
      id("eren"),
      id("noel"),
      id("orin"),
    ]);
  });

  it("lets the lead resume its own loop when no product owner is hired, and keeps that as Lervo debt", async () => {
    const h = host();
    const { room, routing } = await h.start();
    // No product owner: Yuna is a designer here, and Noel leads.
    const noOwner = team.map((agent) =>
      agent.agentId === id("yuna") ? { ...agent, roleName: "Experience Designer" } : agent,
    );
    for (const name of NAMES)
      room.know(`s-${name}`, { ...context(name), team: noOwner, leadAgentId: id("noel") });
    await ackLoop(h, room, "noel", "haru");
    const stop = routing.stopOf("wsp_1");
    expect(stop?.deciders).toEqual([id("noel")]);
    expect(stop?.noProductOwner).toBe(true);
    expect(routing.heldPending("wsp_1")).not.toEqual([]);
    const resumed = await h.turn(
      room,
      "noel",
      "Decided: Haru merges.\nlervo: resume exchange\n@Haru go on.",
    );
    expect(notices(resumed.events)).toContainEqual(
      expect.objectContaining({
        code: "room_exchange_resumed",
        parameters: expect.objectContaining({ by: "Noel" }),
      }),
    );
    expect(routing.stopOf("wsp_1")).toBeUndefined();
    // What the loop held for Noel goes with the end of its own resume turn; the rest, on release.
    const released = [...resumed.deliveries, ...(await room.releaseDue())];
    expect(released.some((item) => item.text.includes("held while their loop was stopped"))).toBe(
      true,
    );
    expect(routing.heldPending("wsp_1")).toEqual([]);
    await routing.sync();
    const [item] = roomExchangeAttentionItems(h.state(), "/repo");
    expect(item).toMatchObject({
      kind: "room_exchange_held",
      state: "lervo_debt",
      resumedFromInside: [id("noel")],
      noProductOwner: true,
    });
  });

  it("P4: a lead inside the loop cannot resume it while a product owner is hired; the product owner can", async () => {
    const h = host();
    const { room, routing } = await h.start();
    for (const name of NAMES) room.know(`s-${name}`, { ...context(name), leadAgentId: id("noel") });
    await ackLoop(h, room, "noel", "haru");
    expect(routing.stopOf("wsp_1")?.deciders).toEqual([id("yuna")]);
    await h.turn(room, "noel", "lervo: resume exchange\n@Haru go on.");
    expect(routing.stopOf("wsp_1")).toBeDefined();
    await h.turn(room, "yuna", "lervo: resume exchange\n@Haru go on.");
    expect(routing.stopOf("wsp_1")).toBeUndefined();
  });
});

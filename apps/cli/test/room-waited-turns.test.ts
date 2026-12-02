import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import type { AnchorState } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { type ConversationTitle, titlesOf } from "../src/room-conversation-title.js";
import type { RoomDelivery } from "../src/room-delivery.js";
import type { RoomEvent } from "../src/room-events.js";
import { type RoomContext, RoomRouter } from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";
import { HELD_PER_SESSION } from "../src/room-held.js";
import { envelopeText } from "../src/room-envelope.js";
import { buildWaited } from "../src/room-waited-batch.js";
import { HOLD_LIMIT_MS } from "../src/room-waited-turns.js";
import { readWaited } from "../src/room-waited.js";

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
  { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
];
const sessions = { agt_elio: "s-elio", agt_ciel: "s-ciel", agt_arin: "s-arin" };

function context(agentId: string, extra: Partial<RoomContext> = {}): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId,
    team,
    sessions: new Map(Object.entries(sessions)),
    ...extra,
  };
}

const said = (text: string): HostedDecodedEvent[] => [
  { kind: "status", event: "turn_started" },
  { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
  { kind: "status", event: "turn_finished" },
];
const working: HostedDecodedEvent[] = [
  { kind: "status", event: "turn_started" },
  { kind: "item", content: { kind: "agent_message", text: "Working." }, createdAtMs: 1 },
];
const owner = (text: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
];

function room(title?: ConversationTitle) {
  let clock = Date.parse("2026-12-01T08:20:00Z");
  let id = 0;
  const recorded: RoomEvent[] = [];
  const router = new RoomRouter(
    () => clock,
    () => `dlv_${++id}`,
    (_root, events) => void recorded.push(...events),
    undefined,
    undefined,
    title === undefined ? undefined : { title },
  );
  for (const agentId of Object.keys(sessions))
    router.know(sessions[agentId as keyof typeof sessions], context(agentId));
  const pass = (ms: number) => {
    clock += ms;
  };
  /** Ciel starts a long turn; Elio asked it, so Ciel owes Elio an answer. */
  const busyCiel = () => {
    router.sent("s-ciel", undefined, owner("Fix the build."));
    router.observe("s-ciel", working);
  };
  /** An agent's turn that mentions Ciel; answers what it delivers now. */
  const mention = (sessionId: string, text: string) => {
    pass(1_000);
    router.sent(sessionId, undefined, owner("Go on."));
    return router.observe(sessionId, said(text));
  };
  return { router, recorded, pass, busyCiel, mention };
}

async function ended(routed: { later: Promise<{ deliveries: RoomDelivery[] }>[] }) {
  const later = await Promise.all(routed.later);
  return later.flatMap((item) => item.deliveries);
}

describe("turns that wait for a busy session (Lervo ADE rooms, #734)", () => {
  it("holds what reaches a busy session, and gives it as one turn, newest first", async () => {
    const { router, recorded, busyCiel, mention } = room();
    busyCiel();
    expect(mention("s-elio", "@Ciel fix the footer.").deliveries).toEqual([]);
    expect(mention("s-arin", "@Ciel the study favours backoff.").deliveries).toEqual([]);
    expect(mention("s-elio", "@Ciel stop and wait for a restore.").deliveries).toEqual([]);

    const end = router.observe("s-ciel", said("Build fixed."));
    const [batch] = await ended(end);
    expect(batch).toMatchObject({ agentId: "agt_ciel", sessionId: "s-ciel" });
    expect(readWaited(batch?.text ?? "")?.map((item) => item.message)).toEqual([
      "@Ciel stop and wait for a restore.",
      "@Ciel the study favours backoff.",
      "@Ciel fix the footer.",
    ]);
    expect(batch?.text).toContain("Elio wrote again later in this conversation (above).");

    // One write of the batch records each mention's receipt, and its end answers each sender.
    const before = recorded.length;
    router.sent("s-ciel", batch?.deliveryId, owner(batch?.text ?? ""));
    expect(recorded.slice(before).map((event) => event.type)).toEqual([
      "room.mention.delivered",
      "room.mention.delivered",
      "room.mention.delivered",
    ]);
    const answered = router.observe("s-ciel", said("Stopped; waiting for the restore."));
    const answers = [
      ...answered.deliveries,
      ...(await Promise.all(answered.later)).flatMap((item) => item.deliveries),
    ];
    expect(answers.map((item) => item.agentId).sort()).toEqual(["agt_arin", "agt_elio"]);
  });

  it("lets a mention made while the batch is built join it, never go ahead of it", async () => {
    const { router, busyCiel, mention } = room();
    // The first check waits until the test lets it go; a second one, for what joined, does not.
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let calls = 0;
    router.checkAnchorsWith(async (messages) => {
      if ((calls += 1) === 1) await gate;
      return messages.map(() => []);
    });
    busyCiel();
    mention("s-elio", "@Ciel fix the footer.");
    const end = router.observe("s-ciel", said("Build fixed."));
    // Ciel's turn ended, but its batch is still being built: a new mention joins it.
    expect(mention("s-arin", "@Ciel one more thing.").deliveries).toEqual([]);
    finish();
    const [batch] = await ended(end);
    expect(readWaited(batch?.text ?? "")?.map((item) => item.from)).toEqual(["Arin", "Elio"]);
    // The batch counts as Ciel's running turn: the next mention waits for its end.
    expect(mention("s-elio", "@Ciel and then?").deliveries).toEqual([]);
  });

  it("releases what a session holds once it wrote nothing for the hold limit", async () => {
    const { router, pass, busyCiel, mention } = room();
    busyCiel();
    mention("s-elio", "@Ciel fix the footer.");
    expect(await router.releaseDue()).toEqual([]);
    pass(HOLD_LIMIT_MS);
    const [batch] = await router.releaseDue();
    expect(batch).toMatchObject({ sessionId: "s-ciel" });
    expect(batch?.text).toContain("Your turn may still be running");
  });

  it("marks what moved, and says when the check failed", async () => {
    const { router, busyCiel, mention } = room();
    const moved: AnchorState = {
      verdict: "moved",
      anchor: { kind: "pull_request", repository: "o/r", number: 865, commit: "e8fb9354a" },
      now: {
        kind: "pull_request",
        pullRequest: { state: "open", head: "ca2f5721c000", commitOnBranch: false },
      },
      checkedAtMs: 1,
    };
    router.checkAnchorsWith((messages) => Promise.resolve(messages.map(() => [moved])));
    busyCiel();
    mention("s-elio", "@Ciel review PR #865 at `e8fb9354a`.");
    const [batch] = await ended(router.observe("s-ciel", said("Done.")));
    expect(batch?.text).toContain(
      "Marks: names commit e8fb9354a, which is not the head of PR #865 and is no longer on its branch.",
    );
    expect(batch?.text).toContain("- PR #865: open, head ca2f5721c.");

    const failing = room();
    failing.router.checkAnchorsWith(() => Promise.reject(new Error("probe crashed")));
    failing.busyCiel();
    failing.mention("s-elio", "@Ciel review PR #865.");
    const [unchecked] = await ended(failing.router.observe("s-ciel", said("Done.")));
    expect(unchecked?.text).toContain(
      "The anchors these messages name were not checked: the check failed.",
    );
  });

  it("shows and orders messages by when they were sent, not when they were held (#734)", () => {
    const at = (time: string) => Date.parse("2026-12-01T" + time + "Z");
    const entry = (deliveryId: string, from: string, message: string) => ({
      delivery: {
        deliveryId,
        workspaceId: "wsp_1",
        agentId: "agt_ciel",
        sessionId: "s-ciel",
        text: envelopeText({ from, role: "Developer", message, recent: [], reason: "mention" }),
      },
    });
    const built = buildWaited(
      [
        {
          ...entry("new", "Arin", "The newer one."),
          heldAtMs: at("09:00:00"),
          sentAtMs: at("09:00:00"),
        },
        // Sent first, but routed late after a restart, so it was held last.
        {
          ...entry("old", "Elio", "The older one."),
          heldAtMs: at("09:30:00"),
          sentAtMs: at("08:19:00"),
        },
      ],
      [],
      [],
      at("09:31:00"),
      false,
    );
    expect(readWaited(built.text)?.map((item) => item.message)).toEqual([
      "The newer one.",
      "The older one.",
    ]);
    expect(built.members).toEqual(["new", "old"]);
    expect(built.text).toContain("the message above was sent at 09:00:00Z");
    expect(built.text).toContain("From Elio (Developer), sent 08:19:00Z in");
  });

  it("names the conversation by its title, or by its ID when no title is found (pli_e5596b37)", async () => {
    const batchWith = async (title?: ConversationTitle) => {
      const { router, busyCiel, mention } = room(title);
      busyCiel();
      mention("s-elio", "@Ciel fix the footer.");
      const [batch] = await ended(router.observe("s-ciel", said("Build fixed.")));
      return batch?.text ?? "";
    };
    const titled = await batchWith(async (id) => (id === "wsp_1" ? "Footer work" : null));
    expect(titled).toContain('in "Footer work".');
    expect(titled).not.toContain("wsp_1");
    // The message still arrives, named as before, when there is no title or the lookup fails.
    for (const title of [
      undefined,
      async () => null,
      async () => "  ",
      () => Promise.reject(new Error("unreadable")),
      () => {
        throw new Error("unreadable");
      },
    ] satisfies (ConversationTitle | undefined)[]) {
      const text = await batchWith(title);
      expect(text).toContain("@Ciel fix the footer.");
      expect(text).toContain('in "wsp_1".');
    }
  });

  it("checks what joins while the titles are read (Orin on #964)", async () => {
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let start: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      start = resolve;
    });
    const { router, busyCiel, mention } = room(async () => {
      start();
      await gate;
      return "Footer work";
    });
    const checked: string[] = [];
    router.checkAnchorsWith((messages) => {
      checked.push(...messages);
      return Promise.resolve(messages.map(() => []));
    });
    busyCiel();
    mention("s-elio", "@Ciel fix the footer.");
    const end = router.observe("s-ciel", said("Build fixed."));
    await asked;
    mention("s-arin", "@Ciel the study favours backoff.");
    finish();
    const [batch] = await ended(end);
    expect(readWaited(batch?.text ?? "")).toHaveLength(2);
    expect(checked.join("\n")).toContain("fix the footer");
    expect(checked.join("\n")).toContain("the study favours backoff");
  });

  it("names each message's own conversation when they come from several (pli_e5596b37)", () => {
    const from = (deliveryId: string, message: string, atMs: number, source?: string) => ({
      delivery: {
        deliveryId,
        workspaceId: "wsp_here",
        agentId: "agt_ciel",
        sessionId: "s-ciel",
        text: envelopeText({
          from: "Elio",
          role: "Developer",
          message,
          recent: [],
          reason: source === undefined ? "mention" : "report",
          ...(source === undefined ? {} : { source }),
        }),
      },
      heldAtMs: atMs,
      sentAtMs: atMs,
    });
    const held = [
      from("a", "From here.", 1_000),
      from("b", "From another.", 2_000, "wsp_other"),
      from("c", "From a third.", 3_000, "wsp_third"),
    ];
    // Two conversations may share a title; a message in one never follows one in the other.
    const titles = new Map([
      ["wsp_here", "Planning"],
      ["wsp_other", "Planning"],
    ]);
    const { text } = buildWaited(held, [], [], 4_000, false, { titles });
    expect(text).toContain('was sent at 00:00:03Z in "wsp_third"');
    expect(text).toContain('sent 00:00:02Z in "Planning":\nFrom another.');
    expect(text).toContain('sent 00:00:01Z in "Planning":\nFrom here.');
    expect(text).not.toContain("wrote again later");
    expect(readWaited(text)?.map((item) => item.message)).toEqual([
      "From a third.",
      "From another.",
      "From here.",
    ]);
  });

  it("leaves out a title that comes late, and shortens a long one to one line", async () => {
    const never: ConversationTitle = (id) =>
      id === "late"
        ? new Promise(() => undefined)
        : Promise.resolve(`Two\nlines ${"가".repeat(100)}`);
    const titles = await titlesOf(["late", "long", "long"], never, 20);
    expect([...titles.keys()]).toEqual(["long"]);
    expect([...(titles.get("long") ?? "")]).toHaveLength(80);
    expect(titles.get("long")).toMatch(/^Two lines 가+…$/u);
  });

  it("says held, not sent, for a message whose send time is not known (#734)", () => {
    const at = (time: string) => Date.parse(`2026-12-01T${time}Z`);
    const entry = (from: string, message: string) => ({
      delivery: {
        deliveryId: from,
        workspaceId: "wsp_1",
        agentId: "agt_ciel",
        sessionId: "s-ciel",
        text: envelopeText({ from, role: "Developer", message, recent: [], reason: "mention" }),
      },
    });
    const unknown = { ...entry("Elio", "No known time."), heldAtMs: at("09:30:00") };
    const known = {
      ...entry("Arin", "A known time."),
      heldAtMs: at("09:40:00"),
      sentAtMs: at("09:00:00"),
    };
    const build = (...held: Parameters<typeof buildWaited>[0]) =>
      buildWaited(held, [], [], at("09:41:00"), false).text;
    expect(build(unknown)).toContain("the message above was held at 09:30:00Z");
    const both = build(known, unknown);
    expect(both).toContain("the message above was held at 09:30:00Z");
    expect(both).toContain("From Arin (Developer), sent 09:00:00Z in");
    const later = build({ ...known, sentAtMs: at("09:40:00") }, unknown);
    expect(later).toContain("From Elio (Developer), held 09:30:00Z in");
    // A reader still finds every message and its sender.
    expect(readWaited(later)).toEqual([
      { from: "Arin", message: "A known time." },
      { from: "Elio", message: "No known time." },
    ]);
  });

  it("says so when a restart took a held message with it", async () => {
    let kept: RoutingState = EMPTY_ROUTING_STATE;
    const file: RoutingFile = {
      update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
    };
    let id = 0;
    const start = async (alive: (holder: string) => boolean = () => true) => {
      const routing = new RoomRoutingStore(
        () => Date.parse("2026-12-01T08:20:00Z"),
        file,
        undefined,
        alive,
      );
      await routing.sync();
      const router = new RoomRouter(
        () => Date.parse("2026-12-01T08:20:00Z"),
        () => `dlv_${++id}`,
        undefined,
        undefined,
        routing,
      );
      for (const agentId of Object.keys(sessions))
        router.know(sessions[agentId as keyof typeof sessions], context(agentId));
      return { router, routing };
    };
    const before = await start();
    before.router.sent("s-ciel", undefined, owner("Fix the build."));
    before.router.observe("s-ciel", working);
    before.router.sent("s-elio", undefined, owner("Go on."));
    expect(before.router.observe("s-elio", said("@Ciel fix the footer.")).deliveries).toEqual([]);
    await before.router.restoreHeld();
    expect(await before.router.releaseDue()).toEqual([]);
    await before.routing.sync();

    // A process that starts while the holder still runs, as in an upgrade's overlap, takes
    // nothing: the holder releases its own.
    const overlapping = await start(() => true);
    await overlapping.router.restoreHeld();
    expect(await overlapping.router.releaseDue()).toEqual([]);

    // Once the holder no longer runs, the next process cannot read the message back without a
    // transcript, so Lervo's line goes in its place and its mention fails.
    const after = await start(() => false);
    await after.router.restoreHeld();
    const [line] = await after.router.releaseDue();
    expect(line).toMatchObject({ agentId: "agt_ciel", sessionId: "s-ciel", workspaceId: "wsp_1" });
    expect(line?.text).toContain(
      "Lervo restarted and could not read back Elio's message sent at 08:20:00Z. Ask Elio for it if you need it.",
    );
    expect(await after.router.releaseDue()).toEqual([]);
  });

  it("answers the request a turn received, and again with the batch of what waited", async () => {
    const { router, mention } = room();
    // Elio's request starts Ciel's turn; Elio follows up while Ciel works.
    const [request] = mention("s-elio", "@Ciel fix the footer.").deliveries;
    router.sent("s-ciel", request?.deliveryId, owner(request?.text ?? ""));
    router.observe("s-ciel", working);
    expect(mention("s-elio", "@Ciel also the header.").deliveries).toEqual([]);
    // Ciel's turn answers the request it received.
    const end = router.observe("s-ciel", said("Footer fixed."));
    expect(end.deliveries.map((item) => item.agentId)).toEqual(["agt_elio"]);
    // The follow-up comes as the next turn, whose end answers Elio again.
    const [batch] = await ended(end);
    router.sent("s-ciel", batch?.deliveryId, owner(batch?.text ?? ""));
    const next = router.observe("s-ciel", said("Header fixed."));
    const answers = [
      ...next.deliveries,
      ...(await Promise.all(next.later)).flatMap((item) => item.deliveries),
    ];
    expect(answers.map((item) => item.agentId)).toEqual(["agt_elio"]);
  });

  it("merges a busy session's oldest held messages into a count at its bound, never sending one early", async () => {
    const { router, busyCiel, mention } = room();
    busyCiel();
    for (let index = 0; index < HELD_PER_SESSION + 2; index += 1)
      expect(mention("s-elio", `@Ciel step ${index}.`).deliveries).toEqual([]);
    const [batch] = await ended(router.observe("s-ciel", said("Done.")));
    expect(batch?.text).toContain(`@Ciel step ${HELD_PER_SESSION + 1}.`);
    expect(batch?.text).toContain("And 2 older messages from Elio were held and only counted.");
  });

  it("keeps a held delivery through a burst of other pending deliveries", () => {
    let state = applyRoutingChange(EMPTY_ROUTING_STATE, {
      kind: "made",
      delivery: { deliveryId: "dlv_held", depth: 1, from: "Elio", atMs: 1 },
    });
    state = applyRoutingChange(state, {
      kind: "held",
      deliveryId: "dlv_held",
      heldFor: { sessionId: "s-ciel", workspaceId: "wsp_1", agentId: "agt_ciel", holder: "1:a" },
    });
    for (let index = 0; index < 300; index += 1)
      state = applyRoutingChange(state, {
        kind: "made",
        delivery: { deliveryId: `dlv_${index}`, depth: 1, from: "Arin", atMs: 2 },
      });
    expect(state.deliveries.some((item) => item.deliveryId === "dlv_held")).toBe(true);
    expect(state.deliveries.some((item) => item.deliveryId === "dlv_0")).toBe(false);
  });

  it("never holds a report, which names no session, so it is still answered below", async () => {
    let clock = 1_000_000;
    let id = 0;
    const router = new RoomRouter(
      () => clock,
      () => `dlv_${++id}`,
    );
    router.know("s-elio", context("agt_elio", { sessions: new Map([["agt_elio", "s-elio"]]) }));
    router.know(
      "s-ciel-sub",
      context("agt_ciel", {
        workspaceId: "wsp_sub",
        sessions: new Map([["agt_ciel", "s-ciel-sub"]]),
        parent: { workspaceId: "wsp_1", startedBy: "agt_elio" },
      }),
    );
    // Elio works; Ciel's report up waits for Elio's turn. A report crosses with no session
    // named, so it goes to the session host as before and is not held.
    router.sent("s-elio", undefined, owner("Plan the release."));
    router.observe("s-elio", working);
    const [report] = router.observe("s-ciel-sub", said("@Elio retries are merged.")).deliveries;
    expect(report).toMatchObject({ workspaceId: "wsp_1", sessionId: null });
    clock += 1_000;
    router.observe("s-elio", said("Planned."));
    // The turn the report starts answers it below.
    router.sent("s-elio", report?.deliveryId, owner(report?.text ?? ""));
    const answer = router.observe("s-elio", said("@Ciel thanks."));
    expect(answer.deliveries).toEqual([
      expect.objectContaining({ workspaceId: "wsp_sub", agentId: "agt_ciel" }),
    ]);
  });
});

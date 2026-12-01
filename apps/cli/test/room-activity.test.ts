import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { SessionActivity } from "../src/room-activity.js";
import type { RoomEvent } from "../src/room-events.js";
import { RoomRouter, type RoomContext } from "../src/room-router.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";
import { HOLD_LIMIT_MS } from "../src/room-waited-turns.js";

const text = (value: string): HostedDecodedEvent => ({
  kind: "item",
  content: { kind: "agent_message", text: value },
  createdAtMs: 1,
});
const finished: HostedDecodedEvent = { kind: "status", event: "turn_finished" };

function clock() {
  let now = 1_000;
  return { now: () => now, pass: (milliseconds: number) => void (now += milliseconds) };
}

describe("which of an agent's sessions works now", () => {
  it("knows nothing of sessions it never saw", () => {
    const activity = new SessionActivity(() => 1);
    expect(activity.working(["s1", "s2", "s3"])).toBeNull();
    expect(activity.working([])).toBeNull();
  });

  it("prefers a session whose turn runs over one whose turn ended later", () => {
    const { now, pass } = clock();
    const activity = new SessionActivity(now);
    activity.began("s2");
    activity.decoded("s2", [text("Committing the fix.")]);
    pass(60_000);
    // Another session answered a room turn since, and went idle.
    activity.began("s3");
    activity.decoded("s3", [text("Noted."), finished]);
    expect(activity.working(["s1", "s2", "s3"])).toBe("s2");
  });

  it("takes the session that wrote last when several turns run", () => {
    const { now, pass } = clock();
    const activity = new SessionActivity(now);
    // A turn whose end never arrived still counts as running, but it wrote long ago.
    activity.began("s1");
    pass(3_600_000);
    activity.decoded("s2", [text("Running the tests.")]);
    expect(activity.working(["s1", "s2"])).toBe("s2");
  });

  it("takes the session whose turn ended last when none runs", () => {
    const { now, pass } = clock();
    const activity = new SessionActivity(now);
    activity.decoded("s3", [text("Done."), finished]);
    pass(1_000);
    activity.decoded("s2", [text("Pushed."), finished]);
    expect(activity.working(["s1", "s2", "s3"])).toBe("s2");
    // Output with nothing in it says nothing.
    pass(1_000);
    activity.decoded("s3", []);
    expect(activity.working(["s1", "s2", "s3"])).toBe("s2");
  });

  it("forgets a session whose process ended", () => {
    const activity = new SessionActivity(() => 1);
    activity.began("s2");
    activity.forget("s2");
    expect(activity.working(["s1", "s2"])).toBeNull();
  });
});

const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
];

/**
 * A conversation where Ciel has three session records. The newest names `s-ciel-3`, which the
 * interface reopened and which sits idle; Ciel works in `s-ciel-2`.
 */
function context(agentId: string): RoomContext {
  return {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryRoot: "/repo",
    provider: "claude",
    agentId,
    team,
    sessions: new Map([
      ["agt_elio", "s-elio"],
      ["agt_ciel", "s-ciel-3"],
    ]),
    agentSessions: new Map([
      ["agt_elio", ["s-elio"]],
      ["agt_ciel", ["s-ciel-1", "s-ciel-2", "s-ciel-3"]],
    ]),
  };
}

function said(value: string): HostedDecodedEvent[] {
  return [{ kind: "status", event: "turn_started" }, text(value), finished];
}

const owner = (value: string): HostedDecodedEvent[] => [
  { kind: "item", content: { kind: "user_message", text: value }, createdAtMs: 1 },
];

function room() {
  const { now, pass } = clock();
  let id = 0;
  const recorded: RoomEvent[] = [];
  const router = new RoomRouter(
    now,
    () => `dlv_${++id}`,
    (_root, events) => void recorded.push(...events),
  );
  router.know("s-elio", context("agt_elio"));
  for (const session of ["s-ciel-1", "s-ciel-2", "s-ciel-3"])
    router.know(session, context("agt_ciel"));
  /**
   * Elio's next turn mentions Ciel; answers the turn that goes to Ciel's session. A turn for a
   * session whose turn runs waits for it, so then the hold limit passes and the batch goes.
   */
  const mention = async () => {
    pass(1_000);
    router.sent("s-elio", undefined, owner("Go on."));
    const [delivery] = router.observe("s-elio", said("@Ciel please review the plan.")).deliveries;
    if (delivery !== undefined) return delivery;
    pass(HOLD_LIMIT_MS);
    const [released] = await router.releaseDue();
    return released;
  };
  return { router, mention, pass, recorded };
}

describe("a mention of an agent with three sessions in the conversation", () => {
  it("goes to the session its newest record names while the process has seen none work", async () => {
    // As after the resident process started: the launch records are all it knows.
    expect((await room().mention())?.sessionId).toBe("s-ciel-3");
  });

  it("goes to the session that works, not to the one its newest record names", async () => {
    const { router, mention, pass } = room();
    // The interface reopened Ciel's third session, which answered once and went idle.
    router.sent("s-ciel-3", undefined, owner("Are you there?"));
    router.observe("s-ciel-3", said("Yes."));
    // Ciel works in its second session: a long turn that has not ended.
    pass(60_000);
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", [{ kind: "status", event: "turn_started" }, text("Editing.")]);
    pass(34 * 60_000);
    expect(await mention()).toMatchObject({ agentId: "agt_ciel", sessionId: "s-ciel-2" });
    // It stays there once that turn ends: the working session is the one that spoke last.
    router.observe("s-ciel-2", [text("Build fixed."), finished]);
    expect((await mention())?.sessionId).toBe("s-ciel-2");
  });

  it("goes to the session whose turn ended last when none runs", async () => {
    const { router, mention, pass } = room();
    router.sent("s-ciel-1", undefined, owner("An old task."));
    router.observe("s-ciel-1", said("Done hours ago."));
    pass(5 * 3_600_000);
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", said("Build fixed."));
    expect((await mention())?.sessionId).toBe("s-ciel-2");
  });

  it("still goes to the session that worked after its process ended", async () => {
    const { router, mention } = room();
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", said("Build fixed."));
    // The session host stops an unattended session after ten idle minutes and reports it.
    router.exited("s-ciel-2");
    expect((await mention())?.sessionId).toBe("s-ciel-2");
    // A session that exited in the middle of a turn runs no turn any more.
    router.sent("s-ciel-1", undefined, owner("An old task."));
    router.observe("s-ciel-1", [text("Working.")]);
    expect((await mention())?.sessionId).toBe("s-ciel-1");
    router.exited("s-ciel-1");
    router.sent("s-ciel-2", undefined, owner("Fix it again."));
    router.observe("s-ciel-2", said("Fixed again."));
    expect((await mention())?.sessionId).toBe("s-ciel-2");
  });

  it("still goes to the session that worked after the resident core restarted", async () => {
    let kept: RoutingState = EMPTY_ROUTING_STATE;
    const file: RoutingFile = {
      update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
    };
    let id = 0;
    const start = async () => {
      const routing = new RoomRoutingStore(() => 1_000_000, file);
      await routing.sync();
      const router = new RoomRouter(
        () => 1_000_000,
        () => `dlv_${++id}`,
        undefined,
        undefined,
        routing,
      );
      router.know("s-elio", context("agt_elio"));
      for (const session of ["s-ciel-1", "s-ciel-2", "s-ciel-3"])
        router.know(session, context("agt_ciel"));
      return { router, routing };
    };
    const before = await start();
    before.router.sent("s-ciel-1", undefined, owner("Fix the build."));
    before.router.observe("s-ciel-1", said("Build fixed."));
    before.router.exited("s-ciel-1");
    await before.routing.sync();
    expect(kept.worked).toEqual([
      { workspaceId: "wsp_1", agentId: "agt_ciel", sessionId: "s-ciel-1", atMs: 1_000_000 },
    ]);

    // The next process has decoded none of Ciel's sessions; the routing state names the one.
    const after = await start();
    after.router.sent("s-elio", undefined, owner("Go on."));
    const [delivery] = after.router.observe("s-elio", said("@Ciel please review.")).deliveries;
    expect(delivery).toMatchObject({ agentId: "agt_ciel", sessionId: "s-ciel-1" });
    // A state that names a session the agent no longer has here is ignored.
    kept = { ...kept, worked: [{ ...kept.worked[0]!, sessionId: "s-gone" }] };
    const later = await start();
    later.router.sent("s-elio", undefined, owner("Go on."));
    const [other] = later.router.observe("s-elio", said("@Ciel please review.")).deliveries;
    expect(other?.sessionId).toBe("s-ciel-3");
  });

  it("records the mention once, whichever session receives it", async () => {
    const { router, mention, recorded } = room();
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    const delivery = await mention();
    router.sent("s-ciel-2", delivery?.deliveryId, owner(delivery?.text ?? ""));
    expect(recorded.map((event) => event.type)).toEqual([
      "room.mention.recorded",
      "room.mention.delivered",
    ]);
  });
});

import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { SessionActivity } from "../src/room-activity.js";
import type { RoomEvent } from "../src/room-events.js";
import { RoomRouter, type RoomContext } from "../src/room-router.js";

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
  /** Elio's next turn mentions Ciel; answers the session the turn goes to. */
  const mention = () => {
    pass(1_000);
    router.sent("s-elio", undefined, owner("Go on."));
    const [delivery] = router.observe("s-elio", said("@Ciel please review the plan.")).deliveries;
    return delivery;
  };
  return { router, mention, pass, recorded };
}

describe("a mention of an agent with three sessions in the conversation", () => {
  it("goes to the session its newest record names while the process has seen none work", () => {
    // As after the resident process started: the launch records are all it knows.
    expect(room().mention()?.sessionId).toBe("s-ciel-3");
  });

  it("goes to the session that works, not to the one its newest record names", () => {
    const { router, mention, pass } = room();
    // The interface reopened Ciel's third session, which answered once and went idle.
    router.sent("s-ciel-3", undefined, owner("Are you there?"));
    router.observe("s-ciel-3", said("Yes."));
    // Ciel works in its second session: a long turn that has not ended.
    pass(60_000);
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", [{ kind: "status", event: "turn_started" }, text("Editing.")]);
    pass(34 * 60_000);
    expect(mention()).toMatchObject({ agentId: "agt_ciel", sessionId: "s-ciel-2" });
    // It stays there once that turn ends: the working session is the one that spoke last.
    router.observe("s-ciel-2", [text("Build fixed."), finished]);
    expect(mention()?.sessionId).toBe("s-ciel-2");
  });

  it("goes to the session whose turn ended last when none runs", () => {
    const { router, mention, pass } = room();
    router.sent("s-ciel-1", undefined, owner("An old task."));
    router.observe("s-ciel-1", said("Done hours ago."));
    pass(5 * 3_600_000);
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", said("Build fixed."));
    expect(mention()?.sessionId).toBe("s-ciel-2");
  });

  it("leaves a session whose process ended, and falls back to the newest record", () => {
    const { router, mention } = room();
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    router.observe("s-ciel-2", [text("Editing.")]);
    expect(mention()?.sessionId).toBe("s-ciel-2");
    router.exited("s-ciel-2");
    expect(mention()?.sessionId).toBe("s-ciel-3");
  });

  it("records the mention once, whichever session receives it", () => {
    const { router, mention, recorded } = room();
    router.sent("s-ciel-2", undefined, owner("Fix the build."));
    const delivery = mention();
    router.sent("s-ciel-2", delivery?.deliveryId, owner(delivery?.text ?? ""));
    expect(recorded.map((event) => event.type)).toEqual([
      "room.mention.recorded",
      "room.mention.delivered",
    ]);
  });
});

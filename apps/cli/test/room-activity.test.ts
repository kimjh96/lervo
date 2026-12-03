import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { SessionActivity } from "../src/room-activity.js";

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

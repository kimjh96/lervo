import { describe, expect, it } from "vitest";

import { fittedStage, nextFit } from "../src/features/conversation/model/line-fit";
import {
  announcedAgents,
  type LineAgent,
  orderedAgents,
  turnStartedAt,
} from "../src/features/conversation/model/working-line";

const agent = (
  name: string | null,
  activity: string,
  extra: Partial<Pick<LineAgent, "lead" | "state" | "retrying">> = {},
): LineAgent => ({
  agentId: `agt_${name ?? "x"}`,
  name,
  lead: extra.lead ?? false,
  state: extra.state ?? "working",
  retrying: extra.retrying ?? false,
  activity: extra.state === "needsYou" ? "Needs you" : activity,
  startedAtMs: null,
  tasks: [],
  unconfirmed: false,
  waits: [],
});

const yuna = agent("Yuna", "Thinking", { lead: true });
const eight = [
  yuna,
  agent("Eren", "Read"),
  { ...agent("Juno", "Retrying", { retrying: true }), activity: "Retrying (2/10)" },
  agent("Noel", "Writing"),
  agent("Sena", "Thinking"),
  agent("Haru", "Thinking"),
  agent("Bora", "Writing"),
  agent("Mira", "Waiting"),
];
const orin = agent("Orin", "Needs you", { state: "needsYou" });

describe("the working line's agents and the form that fits", () => {
  it("shows the first stage that fits, and steps back only with 24 px to spare", () => {
    const widths = [700, 600, 500, 400];
    expect(fittedStage(widths, 720, null)).toBe(0);
    expect(fittedStage(widths, 650, null)).toBe(1);
    expect(fittedStage(widths, 300, null)).toBe(3);
    // Narrowing shows the next stage at once.
    expect(fittedStage(widths, 590, 1)).toBe(2);
    // Widening by less than 24 px keeps the stage shown; past it, the fuller stage returns.
    expect(fittedStage(widths, 610, 2)).toBe(2);
    expect(fittedStage(widths, 624, 2)).toBe(1);
  });

  it("keeps the 24 px to spare when an activity changes the words", () => {
    const widths = [700, 600, 500, 400];
    const last = { key: "before", stages: 4, index: 2, cut: false };
    expect(nextFit(last, "after", widths, 605).index).toBe(2);
    expect(nextFit(last, "after", widths, 624).index).toBe(1);
  });

  it("says when even the last stage is cut, so its words stay still", () => {
    const widths = [700, 600, 500, 400];
    const whole = nextFit({ key: "a", stages: 4, index: 3, cut: false }, "a", widths, 400);
    expect(whole).toMatchObject({ index: 3, cut: false });
    const cut = nextFit(whole, "a", widths, 399);
    expect(cut).toMatchObject({ index: 3, cut: true });
    expect(nextFit(cut, "a", widths, 399)).toBe(cut);
    expect(nextFit(cut, "a", widths, 400).cut).toBe(false);
  });

  it("picks a fuller stage again once it has room, from the stage a narrow line showed", () => {
    const widths = [700, 600, 500, 400];
    // Narrowed to 344 px, the line shows its last stage.
    const folded = fittedStage(widths, 344, null);
    expect(folded).toBe(3);
    // Widened to 724 px, it steps back to the fullest stage, with 24 px to spare.
    expect(fittedStage(widths, 724, folded)).toBe(0);
    // Widened only to 520 px, short of 24 px to spare for the 500 px stage, it holds; at 524 it steps.
    expect(fittedStage(widths, 520, folded)).toBe(3);
    expect(fittedStage(widths, 524, folded)).toBe(2);
  });

  it("reads the line aloud again only when who is on it changes, not at a retry", () => {
    const names = (agents: readonly LineAgent[]) =>
      announcedAgents(agents).map((each) => each.name);
    const retried = eight.map((each) =>
      each.name === "Mira" ? { ...each, retrying: true } : each,
    );
    expect(names(retried)).toEqual(names(eight));
    expect(names([...eight, orin])).not.toEqual(names(eight));
    expect(names([agent(null, "Thinking", { lead: true })])).toEqual([]);
    // One that only waits does nothing now, so it is not read among those at work.
    expect(names([yuna, agent("Kian", "Waiting", { state: "waiting" })])).toEqual(["Yuna"]);
  });

  it("lists who needs the owner, then who works, then who only waits", () => {
    const waiting = agent("Kian", "Waiting", { state: "waiting" });
    expect(orderedAgents([waiting, yuna, orin, eight[1]!]).map((each) => each.name)).toEqual([
      "Orin",
      "Yuna",
      "Eren",
      "Kian",
    ]);
  });

  it("times each agent from the message that started its turn", () => {
    expect(
      turnStartedAt([
        { kind: "user_message", createdAtMs: 1 },
        { kind: "agent_message", createdAtMs: 2 },
        { kind: "peer_message", createdAtMs: 3 },
        { kind: "tool_activity", createdAtMs: 4 },
      ]),
    ).toBe(3);
    expect(turnStartedAt([{ kind: "agent_message", createdAtMs: 2 }])).toBeNull();
  });
});

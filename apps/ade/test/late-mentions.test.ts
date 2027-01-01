import type { AgentSummary } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { PaintedTeams } from "../src/features/conversation/view/late-mentions";

const agent = (agentId: string, displayName: string, origin: "team" | "lervo" = "team") =>
  ({ agentId, displayName, origin }) as AgentSummary;
const BORA = agent("agt_1", "Bora");

describe("a mention found after its row was painted", () => {
  it("is late when the row was painted before the list of agents came", () => {
    const teams = new PaintedTeams();
    teams.painted("row", []);
    expect(teams.isLate("row", "agt_1", "@Bora")).toBe(true);
  });

  it("is not late when the row was painted with that agent, however its name is written", () => {
    const teams = new PaintedTeams();
    teams.painted("row", [BORA]);
    expect(teams.isLate("row", "agt_1", "@bora")).toBe(false);
  });

  it("is not late in a row that was not painted yet", () => {
    expect(new PaintedTeams().isLate("row", "agt_1", "@Bora")).toBe(false);
  });

  it("stays late when the list takes the row away and mounts it again", () => {
    const teams = new PaintedTeams();
    teams.painted("row", []);
    teams.painted("row", [BORA]);
    expect(teams.isLate("row", "agt_1", "@Bora")).toBe(true);
    expect(teams.isLate("other", "agt_1", "@Bora")).toBe(false);
  });

  it("is late when the agent took the name, or came into the team, since", () => {
    const teams = new PaintedTeams();
    teams.painted("renamed", [agent("agt_1", "Nari")]);
    teams.painted("joined", [agent("agt_1", "Bora", "lervo")]);
    expect(teams.isLate("renamed", "agt_1", "@Bora")).toBe(true);
    expect(teams.isLate("joined", "agt_1", "@Bora")).toBe(true);
  });
});

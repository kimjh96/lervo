// Probe for ADR-0725 affected test selection; this pull request is closed unmerged.
import type { AgentSummary } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import {
  autoModelName,
  effortChange,
  tierChangeable,
  tierChoices,
} from "../src/features/agents/model/model-choices";
import { changeFailureCode } from "../src/features/agents/model/roles";
import {
  renameAgent,
  setAgentModel,
  setAgentStatus,
} from "../src/features/agents/model/controller";
import { useAgentStore } from "../src/features/agents/model/store";
import { type ApplicationCommands, RequestFailure } from "../src/ports";

const ciel: AgentSummary = {
  agentId: `agt_${"c".repeat(24)}`,
  displayName: "Ciel",
  roleId: "developer",
  roleName: "Developer",
  status: "active",
  origin: "team",
  revision: 1,
  model: { tier: "strong", effort: "medium", source: "role" },
};

/**
 * A core that answers a change only when `answer` is called, so a test can look at the agents in
 * between, and lists `listed` afterwards.
 */
function slowCore(listed: () => AgentSummary[], refuse: string | false = false) {
  let answer: () => void = () => undefined;
  const commands: ApplicationCommands = {
    async run(command) {
      if (command === "agents.list")
        return { projectId: "prj_a", agents: listed(), roles: [] } as never;
      await new Promise<void>((resolve) => (answer = resolve));
      if (refuse !== false) throw new RequestFailure("application_failed", { coreCode: refuse });
      return {} as never;
    },
  };
  return { commands, answer: () => answer() };
}

const shownName = () => useAgentStore.getState().agents[0]?.displayName;

beforeEach(() => {
  useAgentStore.setState({ projectId: "prj_a", agents: [ciel], loaded: true });
});

describe("a change to an agent", () => {
  it("shows the new name at once, never the old one again while the core answers", async () => {
    const core = slowCore(() => [{ ...ciel, displayName: "Nova", revision: 2 }]);
    const renaming = renameAgent(core.commands, "prj_a", ciel, "Nova");
    expect(shownName()).toBe("Nova");
    await Promise.resolve();
    expect(shownName()).toBe("Nova");
    core.answer();
    await renaming;
    expect(useAgentStore.getState().agents[0]).toMatchObject({ displayName: "Nova", revision: 2 });
  });

  it("shows the agent as it was when the core refuses, and rejects", async () => {
    const core = slowCore(() => [ciel], "agent_conflict");
    const renaming = renameAgent(core.commands, "prj_a", ciel, "Nova");
    expect(shownName()).toBe("Nova");
    core.answer();
    await expect(renaming).rejects.toMatchObject({ code: "application_failed" });
    expect(shownName()).toBe("Ciel");
  });

  it("shows a new model, effort, or status at once", () => {
    const core = slowCore(() => [ciel]);
    void setAgentModel(core.commands, "prj_a", ciel, { tier: "frontier", effort: "high" });
    expect(useAgentStore.getState().agents[0]?.model).toMatchObject({
      tier: "frontier",
      effort: "high",
    });
    void setAgentStatus(core.commands, "prj_a", ciel, "suspended");
    expect(useAgentStore.getState().agents[0]?.status).toBe("suspended");
  });

  it("names the core's code when the core refuses Auto, and shows the agent as it was", async () => {
    const core = slowCore(() => [ciel], "agent_invalid");
    const changing = setAgentModel(core.commands, "prj_a", ciel, {
      tier: "strong",
      effort: "auto",
    });
    expect(useAgentStore.getState().agents[0]?.model).toMatchObject({ effort: "auto" });
    core.answer();
    const failure = await changing.then(
      () => null,
      (error: unknown) => error,
    );
    expect(changeFailureCode(failure)).toBe("agent_invalid");
    expect(useAgentStore.getState().agents[0]?.model).toMatchObject({ effort: "medium" });
  });

  it("asks for Auto on the role's model, never at the owner's other tier (Bora, #1188)", async () => {
    const owned: AgentSummary = {
      ...ciel,
      model: { tier: "frontier", effort: "high", source: "owner", roleTier: "strong" },
    };
    const sent: unknown[] = [];
    const commands: ApplicationCommands = {
      async run(command, parameters) {
        if (command === "agents.list")
          return { projectId: "prj_a", agents: [owned], roles: [] } as never;
        sent.push({ command, parameters });
        return {} as never;
      },
    };
    await setAgentModel(commands, "prj_a", owned, effortChange(owned.model!, "auto"));
    expect(sent).toMatchObject([
      { command: "agent.model", parameters: { tier: "strong", effort: "auto" } },
    ]);
  });
});

describe("the profile's model menu", () => {
  const models = [
    { tier: "frontier", displayName: "Opus 4.7" },
    { tier: "strong", displayName: "Opus" },
    { tier: "balanced", displayName: "Sonnet" },
  ];
  const disabled = (model: { tier: string; effort: string }) =>
    tierChoices(model, models)
      .filter((choice) => choice.disabled)
      .map((choice) => choice.value);

  it("keeps a new hire at Auto on its role's tier, so it never sends a change the core refuses", () => {
    const hire = { tier: "balanced", effort: "auto" };
    expect(tierChangeable(hire)).toBe(false);
    expect(disabled(hire)).toEqual(["frontier", "strong"]);
  });

  it("lets every tier be chosen once an effort is named", () => {
    const named = { tier: "balanced", effort: "high" };
    expect(tierChangeable(named)).toBe(true);
    expect(disabled(named)).toEqual([]);
  });

  it("offers only the role's model at Auto on another tier, and names it (Orin, #1188)", () => {
    // Recorded at Auto on frontier, as a role could leave it before ADR-0723; its role runs on strong.
    const stale = { tier: "frontier", effort: "auto", roleTier: "strong" } as const;
    expect(
      tierChoices(stale, models)
        .filter((choice) => !choice.disabled)
        .map((choice) => choice.value),
    ).toEqual(["strong"]);
    expect(autoModelName({ ...stale, displayName: "Opus 4.7" }, models)).toBe("Opus");
    // A core that lists no role tier keeps the agent's own.
    expect(disabled({ tier: "balanced", effort: "auto" })).toEqual(["frontier", "strong"]);
    expect(autoModelName({ tier: "balanced", displayName: "Sonnet" }, [])).toBe("Sonnet");
  });

  it("moves an agent on another model to its role's model when Auto is chosen (Bora, #1188)", () => {
    // The owner put the agent on frontier; its role runs on strong, where Auto runs.
    const owned = { tier: "frontier", roleTier: "strong" } as const;
    expect(effortChange(owned, "auto")).toEqual({ tier: "strong", effort: "auto" });
    // A named effort keeps the agent's own model.
    expect(effortChange(owned, "high")).toEqual({ tier: "frontier", effort: "high" });
    // A core that does not list the role's tier gets the agent's own, and its refusal explains.
    expect(effortChange({ tier: "frontier" }, "auto")).toEqual({
      tier: "frontier",
      effort: "auto",
    });
  });
});

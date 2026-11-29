import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { HostedSessionAdapter } from "@lervo/adapter-contract";
import { listAgents } from "@lervo/agent-workforce";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hireAgent } from "../src/agent-hire.js";
import { agentLaunchModel } from "../src/agent-launch-model.js";
import { runCli } from "../src/main.js";
import { addProjectRole } from "../src/project-roles.js";
import { resolveParticipants, teamAgents } from "../src/workspace-participants.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A project with two team agents, one of whose role source has gone. */
async function teamWithUnresolvedRole() {
  vi.stubEnv("LERVO_AGENT_ID", "");
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unresolved-launch-"));
  roots.push(root);
  const quiet = { cwd: root, stdout: () => undefined, stderr: () => undefined };
  expect(await runCli(["init", "--root", root, "--name", "unresolved-launch"], quiet)).toBe(0);
  await addProjectRole(
    root,
    { name: "Learning Engineer", description: "Builds the pipeline.", from: "developer" },
    undefined,
  );
  const hire = (roleId: string, displayName: string) =>
    hireAgent(root, { roleId, provider: "claude", displayName, responsibilityPaths: ["*"] });
  const teammate = await hire("developer", "Haru");
  const unresolved = await hire("learning-engineer", "Sena");
  await rm(resolve(root, ".lervo/roles/learning-engineer.json"));
  return { root, teammate, unresolved };
}

describe("an agent whose role does not resolve is shown, never launched (ADR-0674)", () => {
  it("stays in the team but starts no conversation and no session", async () => {
    const { root, teammate, unresolved } = await teamWithUnresolvedRole();
    expect((await listAgents(root)).map((agent) => agent.agentId).sort()).toEqual(
      [teammate.agentId, unresolved.agentId].sort(),
    );
    expect(await teamAgents(root)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ agentId: unresolved.agentId, roleUnresolved: true }),
        expect.not.objectContaining({ roleUnresolved: true }),
      ]),
    );

    await expect(resolveParticipants(root, [unresolved.agentId])).rejects.toMatchObject({
      code: "agent_role_unresolved",
    });
    await expect(resolveParticipants(root, [teammate.agentId])).resolves.toMatchObject({
      agentId: teammate.agentId,
    });
    // Every hosted launch, a new member's or a resumed session's, asks for the agent's model first.
    const adapter = {} as HostedSessionAdapter;
    await expect(agentLaunchModel(root, unresolved.agentId, adapter)).rejects.toMatchObject({
      code: "agent_role_unresolved",
    });
    await expect(agentLaunchModel(root, teammate.agentId, adapter)).resolves.toEqual({});
  });
});

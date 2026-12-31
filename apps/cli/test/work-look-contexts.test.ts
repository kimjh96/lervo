import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
  registerRepository,
} from "@lervo/repository-registry";
import { describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import type { RoomContext } from "../src/room-delivery.js";
import { LookContexts } from "../src/work-look-contexts.js";
import { workRoomPorts } from "../src/work-room-ports.js";
import { teamAgents, type TeamAgent } from "../src/workspace-participants.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

/** pli_51f7663a: each conversation of a look read its project's team again. */
const ROOTS: Readonly<Record<string, string>> = { wsp_one: "/a", wsp_two: "/a", wsp_three: "/b" };
const memberOf = (root: string): TeamAgent => ({
  agentId: `agt_${root}`,
  displayName: root,
  roleName: "Engineer",
});

function look(failing = 0) {
  const read: string[] = [];
  let failures = failing;
  const contexts = new LookContexts(
    async (workspaceId, teamOf) =>
      ({ workspaceId, team: await teamOf(ROOTS[workspaceId]!) }) as unknown as RoomContext,
    async (root) => {
      read.push(root);
      if (failures-- > 0) throw new Error("the registry is busy");
      return [memberOf(root)];
    },
  );
  return { read, contexts };
}

describe("the conversations one look loads", () => {
  it("reads each project's team once, and gives each conversation its own project's", async () => {
    const { read, contexts } = look();
    const teams = [];
    for (const id of Object.keys(ROOTS)) teams.push((await contexts.of(id))?.team);
    expect(teams).toEqual([[memberOf("/a")], [memberOf("/a")], [memberOf("/b")]]);
    expect(read).toEqual(["/a", "/b"]);
  });

  it("reads the team again after a read that failed", async () => {
    const { read, contexts } = look(1);
    await expect(contexts.of("wsp_one")).rejects.toThrow("the registry is busy");
    expect((await contexts.of("wsp_two"))?.team).toEqual([memberOf("/a")]);
    expect(read).toEqual(["/a", "/a"]);
  });

  it("loads a project's real conversations with the one team it read", async () => {
    const { root, juno, orin } = await repository();
    const registryPath = defaultRepositoryRegistryPath();
    await registerRepository({ registryPath, repositoryRoot: root });
    const [registered] = await listRegisteredRepositories(registryPath);
    for (const agentId of [juno, orin])
      await recordHostedLaunch(hostedLaunchRecordsPath(), {
        schemaVersion: 1,
        workspaceId: `wsp_${agentId}`,
        sessionId: `session-${agentId}`,
        agentId,
        provider: "claude",
        projectId: registered!.projectId,
        branch: `lervo/${agentId}`,
        conversationMode: "native",
        argumentDigest: `sha256:${"0".repeat(64)}`,
        settingsDigest: null,
        mcpConfigDigest: null,
        preparedAt: new Date().toISOString(),
      });
    const none = () => undefined;
    const never = () => false;
    const { contextOf } = workRoomPorts(
      ...([never, never, never, () => true, none, none, none] as const),
      ...([undefined, undefined, none, none] as const),
    );
    let teamsRead = 0;
    const contexts = new LookContexts(contextOf, (repositoryRoot) => {
      teamsRead += 1;
      return teamAgents(repositoryRoot);
    });
    for (const agentId of [juno, orin]) {
      const context = await contexts.of(`wsp_${agentId}`);
      expect(context?.agentId).toBe(agentId);
      expect(context?.team.map((agent) => agent.agentId).sort()).toEqual([juno, orin].sort());
    }
    expect(teamsRead).toBe(1);
  });
});

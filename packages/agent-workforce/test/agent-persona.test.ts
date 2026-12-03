import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { changeAgentPersona, listAgents, registerAgent } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-persona-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_agent_persona",
      now: new Date("2026-12-03T00:00:00.000Z"),
    }),
  );
  return root;
}

const PERSONA = "차분하고 짧게 말해요.\n결정은 근거와 함께 말해요.";

describe("an agent's persona (pli_39b90759)", () => {
  it("keeps the owner's words on the record and only their digest in the event", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const events: { payload: Record<string, unknown> }[] = [];
    const set = await changeAgentPersona({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      persona: PERSONA,
      recordEvent: (event) => {
        events.push(event as never);
      },
    });
    expect(set.persona).toBe(PERSONA);
    expect((await listAgents(root)).find((item) => item.agentId === agent.agentId)?.persona).toBe(
      PERSONA,
    );
    expect(events[0]!.payload).toMatchObject({
      changeKind: "persona",
      previousPersonaSha256: null,
      personaSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(JSON.stringify(events)).not.toContain("차분하고");
    const cleared = await changeAgentPersona({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: set.revision,
      persona: null,
    });
    expect(cleared.persona).toBeUndefined();
  });

  it("refuses an empty, overlong, or control-character persona, and a stale revision", async () => {
    const root = await project();
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const change = (persona: string, expectedRevision = agent.revision) =>
      changeAgentPersona({
        repositoryRoot: root,
        agentId: agent.agentId,
        expectedRevision,
        persona,
      });
    for (const persona of ["  ", "가".repeat(2001), "tab\there"])
      await expect(change(persona)).rejects.toMatchObject({ code: "agent_invalid" });
    await expect(change("말을 아껴요.", agent.revision + 1)).rejects.toMatchObject({
      code: "agent_state_conflict",
    });
    expect((await change("가".repeat(2000))).persona).toHaveLength(2000);
  });
});

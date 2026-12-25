import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import {
  addAgentInstruction,
  AGENT_DEFAULTS_PATH,
  readAgentInstructionsInForce,
  registerAgent,
  retireAgentInstruction,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-instructions-in-force-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_instructions_in_force",
      now: new Date("2026-12-25T00:00:00.000Z"),
    }),
  );
  return root;
}

const DEFAULTS = {
  schemaVersion: 1,
  instructions: [
    { kind: "habit", text: "Answer in plain words." },
    { kind: "focus", text: "Keep to your own worktree." },
  ],
};
const SOURCE = {
  via: "app" as const,
  messageIds: ["msg_owner_1"],
  saidAt: "2026-12-25T00:00:00.000Z",
};

describe("the instructions in force for one agent (ADR-0852, section 3)", () => {
  it("are the owner's first, then the defaults of each kind the owner gave none of", async () => {
    const root = await project();
    await mkdir(resolve(root, ".lervo"), { recursive: true });
    await writeFile(resolve(root, AGENT_DEFAULTS_PATH), JSON.stringify(DEFAULTS));
    const agent = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const other = await registerAgent({ repositoryRoot: root, roleId: "developer" });
    const told = await addAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      kind: "habit",
      text: "또박또박 말해요.",
      source: SOURCE,
      recordEvent: () => undefined,
    });
    const { instructionId } = told.instructions![0]!;

    // A hook reads them at every turn's end, so reading creates nothing.
    const { workforce } = await resolveRepositoryCoordinationHome(root, { readOnly: true });
    await rm(resolve(workforce, "assignments"), { recursive: true });
    const inForce = await readAgentInstructionsInForce(root, agent.agentId);
    await expect(access(resolve(workforce, "assignments"))).rejects.toThrow("ENOENT");
    expect(inForce[0]).toMatchObject({
      agentId: agent.agentId,
      instructionId,
      kind: "habit",
      text: "또박또박 말해요.",
    });
    expect(inForce[0]!.displayName).not.toBe("");
    // The role's persona and the repository's focus stay; its habit gives way to the owner's.
    expect(
      inForce
        .slice(1)
        .map((item) => [item.kind, item.instructionId])
        .sort(),
    ).toEqual([
      ["focus", null],
      ["persona", null],
    ]);
    // Another agent has none of what the owner told this one.
    const others = await readAgentInstructionsInForce(root, other.agentId);
    expect(others.every((item) => item.instructionId === null)).toBe(true);
    expect(others.map((item) => item.text)).toContain("Answer in plain words.");

    // A retired instruction is in force no more, and the default of its kind is again.
    await retireAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: told.revision,
      instructionId,
      recordEvent: () => undefined,
    });
    const after = await readAgentInstructionsInForce(root, agent.agentId);
    expect(after.map((item) => item.text)).toContain("Answer in plain words.");
    expect(after.map((item) => item.instructionId)).toEqual([null, null, null]);
  });

  it("are none for an agent the registry does not hold, and for Lervo's own", async () => {
    const root = await project();
    const lervo = await registerAgent({
      repositoryRoot: root,
      roleId: "developer",
      origin: "lervo",
    });
    expect(await readAgentInstructionsInForce(root, "agt_000000000000000000000000")).toEqual([]);
    expect(await readAgentInstructionsInForce(root, lervo.agentId)).toEqual([]);
  });

  it("rejects when the project cannot be read, never reading it as no instructions", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-instructions-in-force-"));
    roots.push(root);
    await expect(readAgentInstructionsInForce(root, "agt_a")).rejects.toThrow();
  });
});

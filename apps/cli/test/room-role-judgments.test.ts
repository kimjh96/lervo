import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { addAgentInstruction, registerAgent } from "@lervo/agent-workforce";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { roleJudgmentLines } from "../src/room-context.js";
import { teamAgents } from "../src/workspace-participants.js";

const roots: string[] = [];
const reviewerSource = join(import.meta.dirname, "../../../.lervo/roles/adversarial-reviewer.json");

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A project holding this repository's adversarial-reviewer role, with a reviewer and a developer. */
async function projectWithReviewer() {
  vi.stubEnv("LERVO_AGENT_ID", "");
  const root = await mkdtemp(resolve(tmpdir(), "lervo-role-judgments-"));
  roots.push(root);
  const quiet = { cwd: root, stdout: () => undefined, stderr: () => undefined };
  expect(await runCli(["init", "--root", root, "--name", "role-judgments"], quiet)).toBe(0);
  await mkdir(resolve(root, ".lervo/roles"), { recursive: true });
  await copyFile(reviewerSource, resolve(root, ".lervo/roles/adversarial-reviewer.json"));
  const reviewer = await registerAgent({
    repositoryRoot: root,
    roleId: "adversarial-reviewer",
    origin: "team",
  });
  const developer = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    origin: "team",
  });
  return { root, reviewer, developer };
}

describe("the judgments a role holds its agents to reach their sessions (ADR-0808)", () => {
  it("gives the reviewer the class-level check even when the owner gave it a persona", async () => {
    const { root, reviewer, developer } = await projectWithReviewer();
    await addAgentInstruction({
      repositoryRoot: root,
      agentId: reviewer.agentId,
      expectedRevision: reviewer.revision,
      kind: "persona",
      text: "Bora는 꼼꼼한 반대편이에요.",
      source: { via: "terminal", messageIds: [], saidAt: "2026-12-09T00:00:00.000Z" },
    });
    const team = await teamAgents(root);
    const self = team.find((agent) => agent.agentId === reviewer.agentId)!;
    // The owner's persona replaces the role's default persona, but not the role's judgments.
    expect(self.instructions?.some((item) => item.text.startsWith("You are the "))).toBe(false);
    expect(self.roleJudgments).toHaveLength(1);
    const lines = roleJudgmentLines(self.roleJudgments)!;
    expect(lines).toMatch(/^Your role holds your work to these judgments/u);
    expect(lines).toContain("return it as a class-level problem: name the class");
    expect(lines).toContain("does not fix the class");

    // Lervo runs the developer role's project-verification check itself, so nothing reaches it.
    const other = team.find((agent) => agent.agentId === developer.agentId)!;
    expect(other.roleJudgments).toBeUndefined();
    expect(roleJudgmentLines(other.roleJudgments)).toBeNull();
  });
});

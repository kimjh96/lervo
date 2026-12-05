import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import { listAgents } from "@lervo/agent-workforce";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hireAgent } from "../src/agent-hire.js";
import { agentLaunchModel } from "../src/agent-launch-model.js";
import { runCli } from "../src/main.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function team() {
  vi.stubEnv("LERVO_AGENT_ID", "");
  const root = await mkdtemp(resolve(tmpdir(), "lervo-effort-auto-"));
  roots.push(root);
  const quiet = { cwd: root, stdout: () => undefined, stderr: () => undefined };
  expect(await runCli(["init", "--root", root, "--name", "effort-auto"], quiet)).toBe(0);
  const hire = (displayName: string) =>
    hireAgent(root, {
      roleId: "developer",
      provider: "claude",
      displayName,
      responsibilityPaths: ["*"],
    });
  return { root, auto: await hire("Juno"), chosen: await hire("Haru") };
}

/** The arguments a new hosted Claude Code session of `agentId` launches with. */
async function launchArguments(root: string, agentId: string): Promise<readonly string[]> {
  const adapter = createClaudeHostedSessionAdapter();
  const launch = adapter.prepareLaunch({
    sessionId: "00000000-0000-4000-8000-000000000001",
    mode: "native",
    workingDirectory: root,
    ...(await agentLaunchModel(root, agentId, adapter)),
    start: { kind: "new" },
  });
  return launch.arguments;
}

describe("an agent's effort left to the provider ('auto')", () => {
  it("is stored by lervo agent model, and its sessions launch without --effort", async () => {
    const { root, auto, chosen } = await team();
    const out: string[] = [];
    const io = { cwd: root, stdout: (line: string) => out.push(line), stderr: () => undefined };
    expect(
      await runCli(
        [
          "agent",
          "model",
          "--agent",
          auto.agentId,
          "--tier",
          "strong",
          "--effort",
          "auto",
          "--revision",
          String(auto.revision),
          "--write",
          "--root",
          root,
        ],
        io,
      ),
    ).toBe(0);
    expect(out.join("")).toContain("at the effort the provider chooses");
    expect((await listAgents(root)).find((agent) => agent.agentId === auto.agentId)?.model).toEqual(
      { tier: "strong", effort: "auto", source: "owner" },
    );

    const left = await launchArguments(root, auto.agentId);
    expect(left).toContain("--model");
    expect(left).not.toContain("--effort");
    // A new hire starts at auto too (ADR-0723); an effort the owner names is kept and passed.
    expect(await launchArguments(root, chosen.agentId)).not.toContain("--effort");
    expect(
      await runCli(
        [
          "agent",
          "model",
          "--agent",
          chosen.agentId,
          "--tier",
          "strong",
          "--effort",
          "xhigh",
          "--revision",
          String(chosen.revision),
          "--write",
          "--root",
          root,
        ],
        io,
      ),
    ).toBe(0);
    const named = await launchArguments(root, chosen.agentId);
    expect(named.slice(named.indexOf("--effort"), named.indexOf("--effort") + 2)).toEqual([
      "--effort",
      "xhigh",
    ]);
  });
});

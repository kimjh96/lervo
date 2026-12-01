import type { ForgeObservation } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  githubRepositoryOf,
  observeForgeCommand,
  type ForgeObservationHookPorts,
} from "../src/forge-observation-hook.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import type { ParsedPostToolUseInput } from "../src/terminal-hook-contract.js";

const orin = `agt_${"b".repeat(24)}`;
const at = "2026-12-01T10:00:00.000Z";

function ports(overrides: Partial<ForgeObservationHookPorts> = {}) {
  const recorded: ForgeObservation[] = [];
  const asked: string[] = [];
  const value: ForgeObservationHookPorts = {
    sessionAgent: async (_provider, sessionId) => {
      asked.push(`agent:${sessionId}`);
      return sessionId === "orin-session" ? { agentId: orin, conversationId: null } : null;
    },
    repositoryOf: async () => "kimjh96/lervo",
    pullRequestOfBranch: async (_repository, branch) => (branch === null ? 885 : 908),
    record: async (observations) => {
      recorded.push(...observations);
    },
    now: () => new Date(at),
    ...overrides,
  };
  return { value, recorded, asked };
}

const call = (command: string, session = "orin-session"): ParsedPostToolUseInput => ({
  event: "PostToolUse",
  providerSessionId: session,
  toolName: "Bash",
  toolInput: { command, description: "x" },
  workingDirectory: "/work",
});
const pr = (number: number) => ({ kind: "pull_request", repository: "kimjh96/lervo", number });

describe("the PostToolUse observation hook", () => {
  it("parses a PostToolUse input with its tool call and directory", () => {
    expect(
      parseTerminalHookIngress(
        JSON.stringify({
          hook_event_name: "PostToolUse",
          session_id: "s1",
          tool_name: "Bash",
          tool_input: { command: "gh pr merge 1" },
          tool_response: { stdout: "merged" },
          cwd: "/work",
        }),
      ),
    ).toEqual({
      event: "PostToolUse",
      providerSessionId: "s1",
      toolName: "Bash",
      toolInput: { command: "gh pr merge 1" },
      workingDirectory: "/work",
    });
  });

  it("records the session's agent from its launch record, never the environment", async () => {
    const fake = ports();
    const observed = await observeForgeCommand(
      call("gh pr review 908 --approve"),
      "claude",
      "/fallback",
      fake.value,
    );
    expect(observed).toEqual([
      { anchor: pr(908), event: "review_commented", agentId: orin, source: "hook", occurredAt: at },
    ]);
    expect(fake.recorded).toEqual(observed);
  });

  it("keeps a session without a launch record as no agent", async () => {
    const fake = ports();
    await observeForgeCommand(call("gh pr comment 908 -b x", "owner"), "claude", "/w", fake.value);
    expect(fake.recorded[0]?.agentId).toBeNull();
  });

  it("resolves a pull request named by branch, or by the checkout's branch", async () => {
    const fake = ports();
    await observeForgeCommand(
      call("gh pr merge feature/x && gh pr comment -b done"),
      "claude",
      "/w",
      fake.value,
    );
    expect(fake.recorded.map((record) => [record.event, record.anchor])).toEqual([
      ["pr_merged", pr(908)],
      ["review_commented", pr(885)],
    ]);
  });

  it("records nothing for a pull request the forge cannot resolve", async () => {
    const fake = ports({
      pullRequestOfBranch: async () => {
        throw new Error("no pull request");
      },
    });
    expect(await observeForgeCommand(call("gh pr merge"), "claude", "/w", fake.value)).toEqual([]);
  });

  it("skips every lookup for a command that cannot act on the forge, or another tool", async () => {
    const fake = ports();
    await observeForgeCommand(call("pnpm test"), "claude", "/w", fake.value);
    await observeForgeCommand(
      { ...call("gh pr merge 1"), toolName: "Read" },
      "claude",
      "/w",
      fake.value,
    );
    await observeForgeCommand(call("gh pr merge 1"), "codex", "/w", fake.value);
    expect(fake.asked).toEqual([]);
    expect(fake.recorded).toEqual([]);
  });

  it("reads a GitHub remote over HTTPS or SSH", () => {
    expect(githubRepositoryOf("https://github.com/kimjh96/lervo.git\n")).toBe("kimjh96/lervo");
    expect(githubRepositoryOf("git@github.com:kimjh96/lervo.git")).toBe("kimjh96/lervo");
    expect(githubRepositoryOf("https://gitlab.com/a/b")).toBeNull();
  });
});

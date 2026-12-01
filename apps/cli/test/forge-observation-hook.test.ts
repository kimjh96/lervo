import {
  EMPTY_FORGE_OBSERVATION_LOG,
  reviewCommentsOn,
  type ForgeObservation,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  githubRepositoryOf,
  observeForgeCommand,
  type ForgeObservationHookPorts,
} from "../src/forge-observation-hook.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import type {
  ParsedPostToolUseInput,
  ParsedPreToolUseInput,
} from "../src/terminal-hook-contract.js";

const orin = `agt_${"b".repeat(24)}`;

const at = "2026-12-01T10:00:00.000Z";

function ports(overrides: Partial<ForgeObservationHookPorts> = {}) {
  const recorded: ForgeObservation[] = [];
  const closed: { toolUseId: string; endedAt: string }[] = [];
  const asked: string[] = [];
  /** Markers left and not cleared, as `phase@occurredAt`. */
  const markers = new Set<string>();
  const value: ForgeObservationHookPorts = {
    sessionAgent: async (_provider, sessionId) => {
      asked.push(`agent:${sessionId}`);
      return sessionId === "orin-session"
        ? { status: "agent", agent: { agentId: orin, conversationId: null } }
        : sessionId === "broken"
          ? { status: "unreadable" }
          : { status: "none" };
    },
    repositoryOf: async () => "kimjh96/lervo",
    pullRequestOfBranch: async (_repository, branch) => (branch === null ? 885 : 908),
    record: async (observations) => {
      recorded.push(...observations);
    },
    close: async (toolUseId, endedAt) => {
      const open = recorded.filter((record) => record.toolUseId === toolUseId);
      closed.push(...open.map(() => ({ toolUseId, endedAt })));
      return open.length > 0;
    },
    mark: async (occurredAt, phase) => {
      const marker = `${phase}@${occurredAt}`;
      markers.add(marker);
      return async () => {
        markers.delete(marker);
      };
    },
    now: () => new Date(at),
    ...overrides,
  };
  return { value, recorded, closed, asked, markers };
}

const call = (
  command: string,
  session = "orin-session",
  toolUseId: string | null = null,
): ParsedPostToolUseInput => ({
  event: "PostToolUse",
  failed: false,
  providerSessionId: session,
  toolName: "Bash",
  toolInput: { command, description: "x" },
  toolUseId,
  workingDirectory: "/work",
});
const start = (command: string, toolUseId: string | null): ParsedPreToolUseInput => ({
  event: "PreToolUse",
  providerSessionId: "orin-session",
  toolName: "Bash",
  toolInput: { command, description: "x" },
  toolUseId,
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
      toolUseId: null,
      workingDirectory: "/work",
      failed: false,
    });
  });

  it("opens a record at a command's start and closes it at its end", async () => {
    const fake = ports();
    const command = "gh pr comment 908 -b done && gh pr checks 908 --watch";
    expect(
      await observeForgeCommand(start(command, "toolu_1"), "claude", "/w", fake.value),
    ).toEqual([
      {
        anchor: pr(908),
        event: "review_commented",
        agentId: orin,
        source: "hook",
        occurredAt: at,
        toolUseId: "toolu_1",
      },
    ]);
    // The end closes what the start opened, and adds nothing.
    expect(
      await observeForgeCommand(
        call(command, "orin-session", "toolu_1"),
        "claude",
        "/w",
        fake.value,
      ),
    ).toEqual([]);
    expect(fake.closed).toEqual([{ toolUseId: "toolu_1", endedAt: at }]);
    expect(fake.recorded).toHaveLength(1);
  });

  it("closes a failed call's open record, and records nothing for one that left none", async () => {
    const fake = ports();
    const command = "gh pr comment 908 -b x && false";
    await observeForgeCommand(start(command, "toolu_2"), "claude", "/w", fake.value);
    const failed = { ...call(command, "orin-session", "toolu_2"), failed: true };
    expect(await observeForgeCommand(failed, "claude", "/w", fake.value)).toEqual([]);
    expect(fake.closed).toEqual([{ toolUseId: "toolu_2", endedAt: at }]);
    // A failed call whose start left no record posts nothing to count: no end-only record.
    const unknown = { ...call(command, "orin-session", "toolu_3"), failed: true };
    expect(await observeForgeCommand(unknown, "claude", "/w", fake.value)).toEqual([]);
    expect(fake.recorded).toHaveLength(1);
  });

  it("clears its marker once the call is recorded, and leaves it when recording fails", async () => {
    const command = "gh pr comment 908 -b done";
    const recorded = ports();
    await observeForgeCommand(start(command, "toolu_m1"), "claude", "/w", recorded.value);
    expect(recorded.recorded).toHaveLength(1);
    expect([...recorded.markers]).toEqual([]);
    // The log's lock or write failed: the record is lost, the marker stays.
    const failing = ports({
      record: async () => {
        throw new Error("lock not taken");
      },
    });
    await expect(
      observeForgeCommand(start(command, "toolu_m2"), "claude", "/w", failing.value),
    ).rejects.toThrow("lock not taken");
    expect([...failing.markers]).toEqual([`start@${at}`]);
    // A lookup that fails at the call's end leaves an end marker.
    const lost = ports({
      sessionAgent: async () => {
        throw new Error("timed out");
      },
    });
    await expect(
      observeForgeCommand(call(command, "orin-session"), "claude", "/w", lost.value),
    ).rejects.toThrow("timed out");
    expect([...lost.markers]).toEqual([`end@${at}`]);
  });

  it("leaves no marker for a call that cannot act on the forge", async () => {
    const fake = ports();
    await observeForgeCommand(start("ls -la", "toolu_m3"), "claude", "/w", fake.value);
    expect([...fake.markers]).toEqual([]);
  });

  it("parses a PostToolUseFailure as a failed end", () => {
    expect(
      parseTerminalHookIngress(
        JSON.stringify({
          hook_event_name: "PostToolUseFailure",
          session_id: "s1",
          tool_name: "Bash",
          tool_input: { command: "gh pr comment 1 -b x" },
          tool_use_id: "toolu_4",
          error: "exit 1",
        }),
      ),
    ).toMatchObject({ event: "PostToolUse", failed: true, toolUseId: "toolu_4" });
  });

  it("records a call at its end when its start left no record, and opens none without an ID", async () => {
    const fake = ports();
    expect(
      await observeForgeCommand(start("gh pr comment 908 -b x", null), "claude", "/w", fake.value),
    ).toEqual([]);
    const ended = await observeForgeCommand(
      call("gh pr comment 908 -b x", "orin-session", "toolu_9"),
      "claude",
      "/w",
      fake.value,
    );
    expect(ended).toEqual([
      { anchor: pr(908), event: "review_commented", agentId: orin, source: "hook", occurredAt: at },
    ]);
  });

  it("opens a window for a forge call it cannot read, and none for a read-only watch", async () => {
    const fake = ports();
    const window = (toolUseId: string) => ({
      anchor: null,
      event: "forge_call",
      agentId: orin,
      source: "hook",
      occurredAt: at,
      toolUseId,
    });
    expect(
      await observeForgeCommand(
        start("curl -X POST https://api.github.com/repos/o/r/issues/908/comments", "toolu_c"),
        "claude",
        "/w",
        fake.value,
      ),
    ).toEqual([window("toolu_c")]);
    // A GitHub tool's input is not read: its call is a window as a whole.
    expect(
      await observeForgeCommand(
        { ...start("", "toolu_m"), toolName: "mcp__github__add_issue_comment", toolInput: {} },
        "claude",
        "/w",
        fake.value,
      ),
    ).toEqual([window("toolu_m")]);
    expect(
      await observeForgeCommand(
        start("gh pr checks 908 --watch", "toolu_w"),
        "claude",
        "/w",
        fake.value,
      ),
    ).toEqual([]);
    // The window closes at the call's end, or its failure, like any record.
    const ended = {
      ...call("curl x https://api.github.com", "orin-session", "toolu_c"),
      failed: true,
    };
    await observeForgeCommand(ended, "claude", "/w", fake.value);
    expect(fake.closed).toEqual([{ toolUseId: "toolu_c", endedAt: at }]);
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

  it("opens an unknown session's window for a forge call of a session whose launch record does not read", async () => {
    // Orin's case: the session may be a holder's, so its comment must not read as the owner's.
    const fake = ports();
    const broken = (command: string) => ({
      ...start(command, "toolu_b"),
      providerSessionId: "broken",
    });
    expect(
      await observeForgeCommand(broken("gh pr review 908 -a"), "claude", "/w", fake.value),
    ).toEqual([
      {
        anchor: null,
        event: "forge_call",
        agentId: null,
        source: "hook",
        occurredAt: at,
        toolUseId: "toolu_b",
        sessionUnknown: true,
      },
    ]);
    expect(await observeForgeCommand(broken("gh pr view 908"), "claude", "/w", fake.value)).toEqual(
      [],
    );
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

  it("opens a window for a pull request the forge cannot resolve", async () => {
    // Orin's case: `gh pr comment -b` on the checkout's branch while the lookup fails or times out.
    const fake = ports({
      pullRequestOfBranch: async () => {
        throw new Error("no pull request");
      },
    });
    expect(
      await observeForgeCommand(
        start("gh pr comment -b done", "toolu_c"),
        "claude",
        "/w",
        fake.value,
      ),
    ).toEqual([
      {
        anchor: null,
        event: "forge_call",
        agentId: orin,
        source: "hook",
        occurredAt: at,
        toolUseId: "toolu_c",
      },
    ]);
    // The holder's own comment from that call is nobody's, so it cannot end the holder's wait.
    const comment: ForgeObservation = {
      anchor: pr(885) as ForgeObservation["anchor"],
      event: "review_commented",
      agentId: null,
      source: "poll",
      occurredAt: new Date(Date.parse(at) + 2_000).toISOString(),
      forgeId: "IC_holder",
      ownAccount: true,
    };
    expect(
      reviewCommentsOn(
        { ...EMPTY_FORGE_OBSERVATION_LOG, observations: [...fake.recorded, comment] },
        { repository: "kimjh96/lervo", number: 885 },
      ),
    ).toEqual([{ at: comment.occurredAt, authorAgentId: null, unattributed: true }]);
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

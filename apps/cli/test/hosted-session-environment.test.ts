import { describe, expect, it } from "vitest";

import type { HostedLaunch } from "@lervo/adapter-contract";

import { withSessionEnvironment } from "../src/hosted-session-environment.js";
import { sessionLabel } from "../src/session-label.js";

const launch = { environment: { PATH: "/usr/bin" } } as unknown as HostedLaunch;

describe("a hosted session's environment", () => {
  it("names the agent and shares the core's Lervo state locations that are set", () => {
    const shared = withSessionEnvironment(
      launch,
      { agentId: "agt_1" },
      {
        LERVO_USER_STATE_DIRECTORY: "/state/dev",
        LERVO_WORKSPACES_HOME: "",
        HOME: "/home/me",
        ANTHROPIC_API_KEY: "secret",
      },
    );
    expect(shared.environment).toEqual({
      PATH: "/usr/bin",
      LERVO_USER_STATE_DIRECTORY: "/state/dev",
      LERVO_AGENT_ID: "agt_1",
    });
  });

  it("adds nothing a default core leaves unset", () => {
    expect(withSessionEnvironment(launch, {}, {}).environment).toEqual({
      PATH: "/usr/bin",
    });
  });

  it("names the session by its Lervo session label, never by the provider's session ID", () => {
    const sessionId = "6f1d0c9e-2b7a-4c55-9d3e-0a1b2c3d4e5f";
    const named = withSessionEnvironment(
      launch,
      { conversationId: "wsp_1", session: { provider: "claude", sessionId } },
      {},
    ).environment;
    expect(named.LERVO_CONVERSATION_ID).toBe("wsp_1");
    expect(named.LERVO_SESSION_LABEL).toMatch(/^[a-f0-9]{24}$/u);
    expect(named.LERVO_SESSION_LABEL).toBe(sessionLabel("claude", sessionId));
    expect(JSON.stringify(named)).not.toContain(sessionId);
    // Two sessions of one agent, or one session ID under two providers, are told apart.
    expect(sessionLabel("claude", sessionId)).not.toBe(sessionLabel("codex", sessionId));
  });
});

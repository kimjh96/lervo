import { describe, expect, it, vi } from "vitest";

import { gateStop } from "../src/terminal-stop-decision.js";
import {
  captureCommitment,
  sessionStateDirectory,
  launchSession,
  memory,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

describe("a Stop (ADR-0700)", () => {
  it("ends the turn of an agent that holds open commitments, every time, and changes none", async () => {
    const { root, juno } = await repository();
    vi.stubEnv("LERVO_USER_STATE_DIRECTORY", sessionStateDirectory());
    await launchSession(juno);
    await captureCommitment(root, juno, "parser/merge");
    await captureCommitment(root, juno, "release/0.78");
    const before = await memory(root, juno);
    const input = { providerSessionId: sessionOf(juno) };
    const roots = { evidenceRoot: root, executionRoot: root };
    for (let stop = 0; stop < 4; stop += 1)
      expect(await gateStop(input, "claude", roots, null)).toEqual({
        blockReason: null,
        systemMessage: null,
      });
    expect(await memory(root, juno)).toEqual(before);
    vi.unstubAllEnvs();
  });
});

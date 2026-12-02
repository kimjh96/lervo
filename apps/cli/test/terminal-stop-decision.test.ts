import { describe, expect, it, vi } from "vitest";

import { gateStop } from "../src/terminal-stop-decision.js";
import {
  caller,
  captureCommitment,
  commitmentStateDirectory,
  launchSession,
  memory,
  repository,
  run,
  sessionOf,
  useCommitmentFixture,
} from "./agent-commitment-fixture.js";

useCommitmentFixture();

describe("a Stop (ADR-0700)", () => {
  it("ends the turn of an agent that holds open commitments, every time, and changes none", async () => {
    const { root, juno } = await repository();
    vi.stubEnv("LERVO_USER_STATE_DIRECTORY", commitmentStateDirectory());
    await launchSession(sessionOf(juno), juno);
    await captureCommitment(root, juno, "parser/merge");
    await run(
      root,
      ["add", "--subject", "release/0.78", "--closes-on", "tag:v0.5.0"],
      caller(juno),
    );
    const before = await memory(root, juno);
    const input = { providerSessionId: sessionOf(juno), providerTurnId: null };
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

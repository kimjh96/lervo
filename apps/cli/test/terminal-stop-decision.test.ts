import { describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import {
  captureCommitment,
  io,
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
    await launchSession(juno);
    await captureCommitment(root, juno, "parser/merge");
    await captureCommitment(root, juno, "release/0.78");
    const before = await memory(root, juno);
    const hook = async (input: object) => {
      const session = io(root, JSON.stringify({ session_id: sessionOf(juno), ...input }));
      const code = await runCli(
        ["terminal", "hook", "--provider", "claude", "--contract", "2"],
        session.value,
      );
      expect(code, session.stderr.join("")).toBe(0);
      return JSON.parse(session.stdout.join("")) as unknown;
    };
    for (const again of [false, true, false]) {
      await hook({ hook_event_name: "UserPromptSubmit", prompt: "Go on." });
      const stop = { hook_event_name: "Stop", stop_hook_active: again };
      expect(await hook({ ...stop, last_assistant_message: "I will go on." })).toEqual({});
    }
    expect(await memory(root, juno)).toEqual(before);
  });
});

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { assignWork, sha256, withNextSteps } from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runCli } from "../src/main.js";
import { HELD_MESSAGE_SHOWN, recordBlocks } from "../src/terminal-stop-decision.js";
import { teamAgents } from "../src/workspace-participants.js";
import {
  CONVERSATION,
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

// pli_e3e1ed02: a turn whose messages name an agent that none of its work reached is sent back
// once; the second Stop of the turn lets it end, and a hand-over on a record lets the next one end.
describe("a Stop after a hand-over in text alone (pli_e3e1ed02)", () => {
  it("keeps the turn open once, and not after the work is given on a record", async () => {
    const { root, juno, orin } = await repository(22);
    const name = (await teamAgents(root)).find(({ agentId }) => agentId === orin)!.displayName;
    const hook = async (input: object) => {
      const session = io(root, JSON.stringify({ session_id: sessionOf(juno), ...input }));
      const code = await runCli(
        ["terminal", "hook", "--provider", "claude", "--contract", "2"],
        session.value,
      );
      expect(code, session.stderr.join("")).toBe(0);
      return JSON.parse(session.stdout.join("")) as { decision?: string; reason?: string };
    };
    const words = `@${name} README progress: the install steps are written.`;
    const stop = (again: boolean) =>
      hook({ hook_event_name: "Stop", stop_hook_active: again, last_assistant_message: words });

    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Tell Orin." });
    const first = await stop(false);
    expect(first.decision).toBe("block");
    expect(first.reason).toContain(`name \`@${name}\` (${orin})`);
    // pli_f04ac257: the name and the missing next step hold the turn together. The message is shown
    // already, so the hold says that once and asks for no repeat.
    expect(first.reason).toContain("named no next step");
    expect(first.reason!.split(HELD_MESSAGE_SHOWN)).toHaveLength(2);
    expect(first.reason).not.toContain("same message");
    expect(await stop(true)).toEqual({});

    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Give it to Orin." });
    const storage = await openProjectStorage(root);
    try {
      const at = new Date().toISOString();
      const by = { kind: "agent" as const, agentId: juno, workspaceId: CONVERSATION };
      const itemId = `pli_${"e".repeat(24)}`;
      // The move names its next step, as `--next` does (pli_a0cabb24): the review comes back.
      const move = moveWork(
        storage,
        (ledger) =>
          withNextSteps(
            assignWork(ledger, {
              itemId,
              by,
              to: { ...by, agentId: orin },
              parentId: null,
              title: "README review",
              doneWhen: "reviewed",
              after: [],
              now: at,
            }),
            ledger,
            {
              agent: by,
              next: [itemId],
              itemId: null,
              providerSessionDigest: sha256(`claude\0${sessionOf(juno)}`),
            },
          ),
        { now: at },
      );
      expect(move.ok).toBe(true);
    } finally {
      await storage.close();
    }
    expect(await stop(false)).toEqual({});
  });
});

// pli_b1b8f789: the Stop reads the turn's earlier messages from the transcript the provider gives it.
describe("a Stop after a name in an earlier message of the turn (pli_b1b8f789)", () => {
  it("reads the session's first transcript at the path the provider gave Stop", async () => {
    const { root, juno, orin } = await repository(22);
    const name = (await teamAgents(root)).find(({ agentId }) => agentId === orin)!.displayName;
    // A directory of its own: a transcript left by an earlier run would already exist (Orin, #1363).
    const claude = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-claude-config-")));
    onTestFinished(() => rm(claude, { recursive: true, force: true }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
    const transcript = resolve(claude, "projects/p/first.jsonl");
    const hook = async (input: object) => {
      const session = io(
        root,
        JSON.stringify({ session_id: sessionOf(juno), transcript_path: transcript, ...input }),
      );
      const code = await runCli(
        ["terminal", "hook", "--provider", "claude", "--contract", "2"],
        session.value,
      );
      expect(code, session.stderr.join("")).toBe(0);
      return JSON.parse(session.stdout.join("")) as { decision?: string; reason?: string };
    };
    // The session's first prompt comes before its transcript exists.
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Tell Orin." });
    await mkdir(dirname(transcript), { recursive: true });
    const earlier = {
      id: "msg_1",
      content: [{ type: "text", text: `@${name}, the README is yours.` }],
    };
    await writeFile(transcript, `${JSON.stringify({ type: "assistant", message: earlier })}\n`);
    const first = await hook({
      hook_event_name: "Stop",
      stop_hook_active: false,
      last_assistant_message: "Done.",
    });
    expect(first.decision).toBe("block");
    expect(first.reason).toContain(`name \`@${name}\` (${orin})`);
  }, 60_000);
});

describe("a turn the checks of its records hold (pli_f04ac257)", () => {
  it("says once that the message is shown, and nothing when no check holds", () => {
    expect(recordBlocks(null, null)).toBeNull();
    expect(recordBlocks("names", null)).toBe(`names\n\n${HELD_MESSAGE_SHOWN}`);
    expect(recordBlocks("names", "steps")).toBe(`names\n\nsteps\n\n${HELD_MESSAGE_SHOWN}`);
  });
});

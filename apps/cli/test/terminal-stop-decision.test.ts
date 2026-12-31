import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { assignWork, sha256, withNextSteps } from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runCli } from "../src/main.js";
import {
  markTurnStopped,
  openTerminalTurn,
  sessionOpenTerminalTurn,
} from "../src/terminal-open-turns.js";
import { HELD_MESSAGE_SHOWN } from "../src/terminal-stop-decision.js";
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
import { limitedTo } from "./hook-delivery-fixture.js";

useSessionFixture();

/** Gives `to` a review from `from`'s session, naming it as that turn's next step, as `--next` does. */
async function reviewGiven(root: string, from: string, to: string): Promise<void> {
  const storage = await openProjectStorage(root);
  try {
    const at = new Date().toISOString();
    const by = { kind: "agent" as const, agentId: from, workspaceId: CONVERSATION };
    const itemId = `pli_${"e".repeat(24)}`;
    const move = moveWork(
      storage,
      (ledger) =>
        withNextSteps(
          assignWork(ledger, {
            itemId,
            by,
            to: { ...by, agentId: to },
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
            providerSessionDigest: sha256(`claude\0${sessionOf(from)}`),
          },
        ),
      { now: at },
    );
    expect(move.ok).toBe(true);
  } finally {
    await storage.close();
  }
}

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
      const text = session.stdout.join("");
      return text === "" ? null : (JSON.parse(text) as unknown);
    };
    for (const again of [false, true, false]) {
      await hook({ hook_event_name: "UserPromptSubmit", prompt: "Go on." });
      const stop = { hook_event_name: "Stop", stop_hook_active: again };
      expect(await hook({ ...stop, last_assistant_message: "I will go on." })).toBeNull();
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
      const text = session.stdout.join("");
      return text === "" ? null : (JSON.parse(text) as { decision?: string; reason?: string });
    };
    const words = `@${name} README progress: the install steps are written.`;
    const stop = (again: boolean) =>
      hook({ hook_event_name: "Stop", stop_hook_active: again, last_assistant_message: words });

    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Tell Orin." });
    const first = await stop(false);
    expect(first?.decision).toBe("block");
    expect(first?.reason).toContain(`name \`@${name}\` (${orin})`);
    // pli_f04ac257: the name and the missing next step hold the turn together. The message is shown
    // already, so the hold says that once and asks for no repeat.
    expect(first?.reason).toContain("named no next step");
    expect(first!.reason!.split(HELD_MESSAGE_SHOWN)).toHaveLength(2);
    expect(first?.reason).not.toContain("same message");
    expect(await stop(true)).toBeNull();

    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Give it to Orin." });
    await reviewGiven(root, juno, orin);
    expect(await stop(false)).toBeNull();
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
      const text = session.stdout.join("");
      return text === "" ? null : (JSON.parse(text) as { decision?: string; reason?: string });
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
    expect(first?.decision).toBe("block");
    expect(first?.reason).toContain(`name \`@${name}\` (${orin})`);
  }, 60_000);
});

// pli_d3935de6: a background task's notification runs the prompt hook inside the turn. The turn
// still began at its first prompt, for its words and for the work it gave.
describe("a Stop after a notification came inside the turn (pli_d3935de6)", () => {
  const notification = "<task-notification><status>completed</status></task-notification>";

  async function turnWithNotification(gives: boolean, notified = true) {
    const { root, juno, orin } = await repository(22);
    const name = (await teamAgents(root)).find(({ agentId }) => agentId === orin)!.displayName;
    const claude = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-claude-config-")));
    onTestFinished(() => rm(claude, { recursive: true, force: true }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", claude);
    const transcript = resolve(claude, "projects/p/session.jsonl");
    await mkdir(dirname(transcript), { recursive: true });
    let lines = '{"type":"user"}\n';
    await writeFile(transcript, lines);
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
      const text = session.stdout.join("");
      return text === "" ? null : (JSON.parse(text) as { decision?: string; reason?: string });
    };
    await hook({ hook_event_name: "UserPromptSubmit", prompt: "Give it to Orin." });
    if (gives) await reviewGiven(root, juno, orin);
    const say = async (id: string, text: string) => {
      const message = { id, content: [{ type: "text", text }] };
      lines += `${JSON.stringify({ type: "assistant", message })}\n`;
      await writeFile(transcript, lines);
    };
    await say("msg_1", `@${name}, please review it.`);
    if (notified) await hook({ hook_event_name: "UserPromptSubmit", prompt: notification });
    const stop = (words: string, again = false) =>
      hook({ hook_event_name: "Stop", stop_hook_active: again, last_assistant_message: words });
    const give = () => reviewGiven(root, juno, orin);
    const prompt = (words: string) => hook({ hook_event_name: "UserPromptSubmit", prompt: words });
    /** Runs `act` and leaves the marker it removed, as a Stop cut off before its records does. */
    const markerKept = async <T>(act: () => Promise<T>): Promise<T> => {
      const digest = sha256(`claude\0${sessionOf(juno)}`);
      const marker = (await sessionOpenTerminalTurn(root, digest))!;
      const result = await act();
      await openTerminalTurn(root, marker);
      await markTurnStopped(root, digest, new Date().toISOString());
      return result;
    };
    return { name, orin, stop, prompt, give, markerKept, say };
  }

  it("counts the work given and the next step named before it", async () => {
    const { name, stop } = await turnWithNotification(true);
    expect(await stop(`@${name} has the review.`)).toBeNull();
  }, 60_000);

  it("still holds a name said before it that no work backs", async () => {
    const { name, orin, stop } = await turnWithNotification(false);
    const held = await stop("The command ended.");
    expect(held?.decision).toBe("block");
    expect(held?.reason).toContain(`name \`@${name}\` (${orin})`);
  }, 60_000);

  it("starts a new turn at the prompt after a Stop whose marker stayed", async () => {
    const { stop, prompt, name, markerKept } = await turnWithNotification(true);
    expect(await markerKept(() => stop(`@${name} has the review.`))).toBeNull();
    await prompt("What is next?");
    expect((await stop("Nothing."))?.reason).toContain("named no next step");
  }, 60_000);

  // pli_eaab4a96: the first Stop records the turn and removes its marker, but the turn goes on.
  it("counts work given after a Stop held the turn, once a notification came inside it", async () => {
    const { name, stop, give, prompt } = await turnWithNotification(false, false);
    expect((await stop(`@${name}, please review it.`))?.decision).toBe("block");
    await give();
    await prompt(notification);
    expect(await stop(`@${name} has the review.`)).toBeNull();
    await prompt("What is next?");
    expect((await stop("Nothing."))?.reason).toContain("named no next step");
  }, 60_000);

  // pli_c3162d6f: a check past its limit holds the turn, so the tests above fail on a slow machine
  // when a limit stands outside the table that gives tests ample ones.
  it.each([
    ["the names it checks", { textHandoff: 0 }, "(text_handoff_deadline)"],
    ["the next steps it checks", { nextSteps: 0 }, "(next_steps_deadline)"],
  ])("takes the limit of %s from the hook limits", async (_what, limits, code) => {
    const { name, stop } = await turnWithNotification(true);
    limitedTo(limits);
    expect((await stop(`@${name} has the review.`))?.reason).toContain(code);
  });

  // Bora, 150a7ac3cb: a notification's marker held the turn's start and stayed at the second Stop.
  it.each([
    ["right after it was held", false],
    ["after a notification came inside it", true],
  ])(
    "starts a new turn at the prompt after a held turn ended %s",
    async (_when, notified) => {
      const { name, stop, give, prompt, say } = await turnWithNotification(false, false);
      expect((await stop(`@${name}, please review it.`))?.decision).toBe("block");
      await give();
      if (notified) await prompt(notification);
      await say("msg_2", "Given.");
      expect(await stop("Given.", true)).toBeNull();
      await prompt("What is next?");
      expect((await stop("Nothing."))?.reason).toContain("named no next step");
    },
    60_000,
  );

  // Bora, 150a7ac3cb: the holding Stop answers before it removes its marker.
  it("does not hold the words a Stop held once more, when its marker still stands", async () => {
    const { name, stop, prompt, markerKept } = await turnWithNotification(false, false);
    const held = await markerKept(() => stop(`@${name}, please review it.`));
    expect(held?.reason).toContain(`name \`@${name}\``);
    await prompt(notification);
    const again = await stop("The task ended.");
    expect(again?.reason).toContain("named no next step");
    expect(again?.reason).not.toContain(`@${name}`);
  }, 60_000);
});

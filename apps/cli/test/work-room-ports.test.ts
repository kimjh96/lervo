import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { committedFilesSince, lastAgentMessage, newWorkItemId } from "../src/work-room-ports.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-work-ports-"));
  roots.push(root);
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout;
  await git("init", "-q", "-b", "main");
  const commit = async (file: string, message: string) => {
    await writeFile(resolve(root, file), message);
    await git("add", file);
    await git("commit", "-q", "-m", message);
  };
  await commit("first", "first");
  return { root, git, commit };
}
const soon = () => Math.floor(Date.now() / 1000) * 1000;

describe("a commit that changes files (ADR-0700)", () => {
  it("counts the agent's own commit and nothing from before", async () => {
    const { root, commit } = await repository();
    expect(await committedFilesSince(root, Date.now() + 2_000)).toBe(false);
    const since = soon();
    await commit("second", "second");
    expect(await committedFilesSince(root, since)).toBe(true);
  });

  it("does not count an empty commit", async () => {
    const { root, git } = await repository();
    await new Promise((settle) => setTimeout(settle, 1_100));
    const since = soon();
    await git("commit", "-q", "--allow-empty", "-m", "empty");
    expect(await committedFilesSince(root, since)).toBe(false);
  });

  it("does not count a merge, or commits that came with one", async () => {
    const { root, git, commit } = await repository();
    await git("checkout", "-q", "-b", "other");
    await commit("other", "other");
    await git("checkout", "-q", "main");
    await commit("mine", "mine");
    await new Promise((settle) => setTimeout(settle, 1_100));
    const since = soon();
    await git("merge", "-q", "--no-edit", "other");
    expect(await committedFilesSince(root, since)).toBe(false);
  });

  it("does not count when the start of the turn is not known, or Git cannot be read", async () => {
    const { root, commit } = await repository();
    await commit("second", "second");
    expect(await committedFilesSince(root, 0)).toBe(false);
    expect(await committedFilesSince(resolve(root, "missing"), soon())).toBe(false);
  });
});

describe("what a turn needs besides (ADR-0700)", () => {
  it("makes a new record's ID", () => {
    expect(newWorkItemId()).toMatch(/^pli_[a-f0-9]{24}$/u);
    expect(newWorkItemId()).not.toBe(newWorkItemId());
  });

  it("finds the agent's last message in a transcript", async () => {
    const item = (kind: string, text: string) => ({ content: { kind, text }, createdAtMs: 1 });
    async function* transcript(...items: object[]) {
      yield* items as never[];
    }
    expect(
      await lastAgentMessage(
        transcript(
          item("agent_message", "one"),
          item("user_message", "you"),
          item("agent_message", "two"),
          item("tool_activity", "x"),
        ) as never,
      ),
    ).toBe("two");
    expect(await lastAgentMessage(transcript(item("user_message", "you")) as never)).toBeNull();
  });

  it("finds the last message of the turn that ran at a time, not of a later turn (pli_51776478)", async () => {
    const item = (kind: string, text: string, createdAtMs: number, endsTurn?: true) => ({
      content: { kind, text },
      createdAtMs,
      ...(endsTurn === undefined ? {} : { endsTurn }),
    });
    async function* transcript(...items: object[]) {
      yield* items as never[];
    }
    const answered = () =>
      transcript(
        item("user_message", "Noel asks", 10),
        item("agent_message", "Let me check.", 20),
        // `lervo work return` ran at 25.
        item("agent_message", "Accepted.", 30),
        item("user_message", "The owner writes", 40),
        item("agent_message", "I reviewed the roadmap.", 50),
      );
    expect(await lastAgentMessage(answered() as never, 25)).toBe("Accepted.");
    expect(await lastAgentMessage(answered() as never)).toBe("I reviewed the roadmap.");
    // The message that ends the turn, where its provider marks it.
    const marked = transcript(
      item("agent_message", "Accepted.", 30, true),
      item("agent_message", "After the hook.", 32),
    );
    expect(await lastAgentMessage(marked as never, 25)).toBe("Accepted.");
    // pli_f04ac257: a Stop hook held the turn after its hand-over was shown, and it ended with one
    // short line; the words read back carry the hand-over too, as the room keeps them.
    const held = () =>
      transcript(
        item("agent_message", "Let me check.", 20),
        item("agent_message", "@Noel, please review #1279.", 30),
        item("agent_message", "Recorded as Noel's work.", 40, true),
        item("agent_message", "@Noel, a later turn.", 50),
      );
    const addressed = (text: string) => text.startsWith("@Noel");
    expect(await lastAgentMessage(held() as never, 25, addressed)).toBe(
      "@Noel, please review #1279.\n\nRecorded as Noel's work.",
    );
    expect(await lastAgentMessage(held() as never)).toBe("@Noel, a later turn.");
    // Bora, #1353: the held answer named nobody with `@`; the transcript marks that it ended an
    // answer, so the words read back keep it, and not the text between tool calls.
    const unnamed = transcript(
      item("agent_message", "Reading the diff first.", 20),
      { ...item("agent_message", "Noel, please review #1353.", 30), endsAnswer: true },
      { ...item("agent_message", "Recorded.", 40, true), endsAnswer: true },
    );
    expect(await lastAgentMessage(unnamed as never, 25, () => false)).toBe(
      "Noel, please review #1353.\n\nRecorded.",
    );
    // The owner's words that join the turn end it early here, as the function says.
    const joined = transcript(
      item("agent_message", "Working.", 30),
      item("user_message", "The owner adds", 35),
      item("agent_message", "Accepted.", 38, true),
    );
    expect(await lastAgentMessage(joined as never, 25)).toBe("Working.");
  });
});

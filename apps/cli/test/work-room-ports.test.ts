import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  committedFilesSince,
  messageIn,
  messageInTranscript,
  newWorkItemId,
} from "../src/work-room-ports.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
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
});

describe("whether a session's transcript shows the owner's message (pli_b90d54f6)", () => {
  const saidAt = "2026-12-18T00:00:00.000Z";
  async function* items(...texts: string[]) {
    for (const text of texts)
      yield {
        content: { kind: "user_message" as const, text },
        createdAtMs: Date.parse(saidAt),
      };
  }

  it("says nothing when no transcript can be read, apart from one that lacks the message", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-work-ports-"));
    roots.push(root);
    // No launch names the session: Lervo has no transcript to read, as for a provider without one.
    vi.stubEnv("LERVO_USER_STATE_DIRECTORY", root);
    expect(await messageInTranscript({ sessionId: "session", saidAt, text: "one" })).toBeNull();
    expect(await messageIn(items(), saidAt, "one")).toBe(false);
    expect(await messageIn(items("two", " one "), saidAt, "one")).toBe(true);
  });
});

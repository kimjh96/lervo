import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { recordOwnerTurn } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KEPT_MESSAGES } from "./work-origin-fixture.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  messageIn,
  messageInTranscript,
  newWorkItemId,
  workRoomPorts,
} from "../src/work-room-ports.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const none = () => undefined;
/** The resident's ports with nothing running and every report ignored. */
const residentPorts = () =>
  workRoomPorts(
    () => false,
    () => false,
    () => false,
    () => true,
    none,
    none,
    none,
    undefined,
    undefined,
    none,
    none,
  );

describe("the owner's words of the calls of one look (pli_8dca1c5b)", () => {
  it("reads each kept message once for every call", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-work-ports-"));
    roots.push(root);
    await recordOwnerTurn(root, {
      turn: "Go on.",
      precedingAgentTurn: null,
      messageId: `msg_${"1".repeat(24)}`,
      now: new Date(),
    });
    const { ownerWords } = residentPorts();
    const origin = `pli_${"1".repeat(24)}`;
    const first = await ownerWords?.(root, origin);
    expect(first).toMatchObject({ reading: { turns: [{ words: "Go on." }] } });
    // A second read of the file would fail, and the call would say the words are unreadable.
    const kept = resolve(root, KEPT_MESSAGES);
    for (const name of await readdir(kept)) await chmod(resolve(kept, name), 0o000);
    expect(await ownerWords?.(root, origin)).toEqual(first);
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
    const one = { saidAt, text: "one" };
    expect(await messageInTranscript({ sessionId: "session", ...one }, null)).toBeNull();
    expect(await messageIn(items(), { ...one, lastWords: null })).toBe("absent");
    expect(await messageIn(items("two", " one "), { ...one, lastWords: null })).toBe("shown");
  });
});

describe("a session's checkout that could not be looked up (pli_9fdc9c26)", () => {
  it("rejects the pushed heads and leaves the commits unknown, never none", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-work-ports-"));
    roots.push(root);
    vi.stubEnv("LERVO_USER_STATE_DIRECTORY", root);
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: "wsp_room",
      sessionId: "ses_juno",
      provider: "claude",
      projectId: "prj_registered",
      branch: "juno/work",
      conversationMode: "native",
      argumentDigest: "sha256:arguments",
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: "2026-12-18T00:00:00.000Z",
    });
    // A registry anyone may read is unsafe, so looking up the session's checkout fails.
    await writeFile(resolve(root, "repositories.json"), "{}", { mode: 0o644 });
    const ports = residentPorts();
    await expect(ports.pushed?.("ses_juno")).rejects.toMatchObject({
      code: "repository_registry_invalid",
    });
    expect(await ports.changedFiles?.("ses_juno", 1)).toMatchObject({
      unknown: "worktree_unreadable",
      error: expect.objectContaining({ code: "repository_registry_invalid" }),
    });
  });
});

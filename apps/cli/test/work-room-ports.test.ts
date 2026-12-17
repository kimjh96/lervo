import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { messageIn, messageInTranscript, newWorkItemId } from "../src/work-room-ports.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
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

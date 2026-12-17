import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  HOSTED_TRANSCRIPT_BOUND_BYTES,
  type HostedSessionAdapter,
  type HostedSessionRecords,
} from "@lervo/adapter-contract";
import { afterEach, describe, expect, it } from "vitest";

import { readHeldEffects } from "../src/held-effect-debt.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { planSessionLaunch, rotatedSessionId } from "../src/hosted-session-rotation.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A provider that keeps one record per session ID, whose removal may fail. */
function provider(records: Map<string, number>, failing = new Set<string>()) {
  const removed: string[] = [];
  const adapter: HostedSessionAdapter & HostedSessionRecords = {
    provider: "claude",
    capabilities: { resume: true },
    sessionRecordBytes: async ({ sessionId }: { sessionId: string }) =>
      records.get(sessionId) ?? null,
    removeSessionRecord: async ({ sessionId }: { sessionId: string }) => {
      if (failing.has(sessionId)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      removed.push(sessionId);
      records.delete(sessionId);
    },
  } as unknown as HostedSessionAdapter & HostedSessionRecords;
  return { adapter, removed };
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-session-rotation-"));
  roots.push(root);
  return root;
}

const workingDirectory = "/worktree";

describe("the session a rotation starts (ADR-0821)", () => {
  it("follows from the session it continues alone, as a UUID", () => {
    const first = rotatedSessionId("0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a00");
    expect(rotatedSessionId("0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a00")).toBe(first);
    expect(rotatedSessionId("0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a01")).not.toBe(first);
    expect(rotatedSessionId(first)).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("a launch past the transcript bound (ADR-0821)", () => {
  it("rotates a resting session at the bound and continues it", async () => {
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const plan = await planSessionLaunch({
      adapter,
      session: { sessionId: "old", workingDirectory, continues: undefined },
      runs: false,
      carried: true,
      repositoryRoot,
    });
    expect(plan).toEqual({ continuation: "rotate", continues: "old" });
    expect(removed).toEqual([]);
  });

  it("resumes a resting session at the bound when its launcher does not carry the conversation", async () => {
    // A session host from before ADR-0821 keeps no conversation across a change of session ID,
    // so a new session would leave the old one's conversation behind and later remove its record.
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const plan = await planSessionLaunch({
      adapter,
      session: { sessionId: "old", workingDirectory, continues: undefined },
      runs: false,
      carried: false,
      repositoryRoot,
    });
    expect(plan).toEqual({ continuation: "resume", continues: undefined });
    expect(removed).toEqual([]);
  });

  it("keeps what a session continues while it runs or has not run yet", async () => {
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const running = await planSessionLaunch({
      adapter,
      session: { sessionId: "new", workingDirectory, continues: "old" },
      runs: true,
      carried: true,
      repositoryRoot,
    });
    expect(running).toEqual({ continuation: "resume", continues: "old" });
    const unrun = await planSessionLaunch({
      adapter,
      session: { sessionId: "new", workingDirectory, continues: "old" },
      runs: false,
      carried: true,
      repositoryRoot,
    });
    expect(unrun).toEqual({ continuation: "start", continues: "old" });
    expect(removed).toEqual([]);
  });

  it("removes the continued record once the new session rested with a record of its own", async () => {
    const repositoryRoot = await repository();
    const records = new Map([
      ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
      ["new", 10],
    ]);
    const { adapter, removed } = provider(records);
    const plan = await planSessionLaunch({
      adapter,
      session: { sessionId: "new", workingDirectory, continues: "old" },
      runs: false,
      carried: true,
      repositoryRoot,
    });
    expect(plan).toEqual({ continuation: "resume", continues: undefined });
    expect(removed).toEqual(["old"]);
    expect([...records.keys()]).toEqual(["new"]);
  });

  it("holds a failed removal as Lervo debt, resumes instead of rotating, and clears it once removed", async () => {
    const repositoryRoot = await repository();
    const records = new Map([
      ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
      ["new", HOSTED_TRANSCRIPT_BOUND_BYTES],
    ]);
    const failing = new Set(["old"]);
    const { adapter } = provider(records, failing);
    const session = { sessionId: "new", workingDirectory, continues: "old" };
    const held = await planSessionLaunch({
      adapter,
      session,
      runs: false,
      carried: true,
      repositoryRoot,
    });
    expect(held).toEqual({ continuation: "resume", continues: "old" });
    expect(await readHeldEffects(repositoryRoot)).toMatchObject([
      {
        effect: "provider_transcript_removal",
        subject: providerSessionDigest("claude", "old"),
        reasonCode: "removal_failed",
        attempts: 1,
      },
    ]);

    failing.clear();
    const rotated = await planSessionLaunch({
      adapter,
      session,
      runs: false,
      carried: true,
      repositoryRoot,
    });
    expect(rotated).toEqual({ continuation: "rotate", continues: "new" });
    expect(await readHeldEffects(repositoryRoot)).toEqual([]);
  });
});

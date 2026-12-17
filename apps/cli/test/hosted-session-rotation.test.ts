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
import { planSessionLaunch } from "../src/hosted-session-rotation.js";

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

describe("a launch past the transcript bound (ADR-0821)", () => {
  it("rotates a resting session at the bound and continues it", async () => {
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const plan = await planSessionLaunch({
      adapter,
      session: { sessionId: "old", workingDirectory, continues: undefined },
      runs: false,
      repositoryRoot,
    });
    expect(plan).toEqual({ continuation: "rotate", continues: "old" });
    expect(removed).toEqual([]);
  });

  it("keeps what a session continues while it runs or has not run yet", async () => {
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const running = await planSessionLaunch({
      adapter,
      session: { sessionId: "new", workingDirectory, continues: "old" },
      runs: true,
      repositoryRoot,
    });
    expect(running).toEqual({ continuation: "resume", continues: "old" });
    const unrun = await planSessionLaunch({
      adapter,
      session: { sessionId: "new", workingDirectory, continues: "old" },
      runs: false,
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
    const held = await planSessionLaunch({ adapter, session, runs: false, repositoryRoot });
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
    const rotated = await planSessionLaunch({ adapter, session, runs: false, repositoryRoot });
    expect(rotated).toEqual({ continuation: "rotate", continues: "new" });
    expect(await readHeldEffects(repositoryRoot)).toEqual([]);
  });
});

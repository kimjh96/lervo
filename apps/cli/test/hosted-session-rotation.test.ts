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
import {
  CONTEXT_CARRIED,
  CONTEXT_NOT_CARRIED,
  newSessionStart,
  reportContextNotCarried,
} from "../src/hosted-context-carry.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import { planSessionLaunch } from "../src/hosted-session-rotation.js";
import type { HostedTranscriptRemoval } from "../src/hosted-transcript-removals.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A provider that keeps one record per session ID, whose removal may fail. Of the sessions in
 * `beside` it keeps something besides the record.
 */
function provider(
  records: Map<string, number>,
  failing = new Set<string>(),
  beside = new Set<string>(),
) {
  const removed: string[] = [];
  const adapter: HostedSessionAdapter & HostedSessionRecords = {
    provider: "claude",
    capabilities: { resume: true },
    sessionRecordBytes: async ({ sessionId }: { sessionId: string }) =>
      records.get(sessionId) ?? null,
    keepsSessionRecord: async ({ sessionId }: { sessionId: string }) =>
      records.has(sessionId) || beside.has(sessionId),
    removeSessionRecord: async ({ sessionId }: { sessionId: string }) => {
      if (failing.has(sessionId)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      removed.push(sessionId);
      records.delete(sessionId);
      beside.delete(sessionId);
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

type Launch = Parameters<typeof planSessionLaunch>[0];

/** The plan of a launch of `sessionId`, resting unless `launch` says otherwise. */
async function plan(
  adapter: HostedSessionAdapter,
  sessionId: string,
  launch: Partial<Omit<Launch, "session" | "adapter">> & { readonly continues?: string } = {},
) {
  const { continues, ...rest } = launch;
  return planSessionLaunch({
    adapter,
    session: { sessionId, workingDirectory, continues, workspaceId: "wsp_a", agentId: "agt_a" },
    mode: "native",
    runs: () => false,
    processNames: async () => false,
    carried: true,
    repositoryRoot: rest.repositoryRoot ?? (await repository()),
    noteRemoval: async () => undefined,
    ...rest,
  });
}

/** Keeps every step a removal noted. */
function journal(refuses?: string) {
  const notes: (HostedTranscriptRemoval & { readonly step: string })[] = [];
  const noteRemoval: Launch["noteRemoval"] = async (step, removal) => {
    if (step === refuses) throw new Error("disk full");
    notes.push({ step, ...removal });
  };
  return { notes, noteRemoval };
}

const old = "0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a00";

describe("the session a rotation starts (ADR-0821)", () => {
  it("follows from the session it continues alone, as a UUID", async () => {
    const other = "0b5c3f0e-2a8d-4c1e-9f1a-5d7e3b2c1a01";
    const { adapter } = provider(
      new Map([
        [old, HOSTED_TRANSCRIPT_BOUND_BYTES],
        [other, HOSTED_TRANSCRIPT_BOUND_BYTES],
      ]),
    );
    const { sessionId } = await plan(adapter, old);
    expect((await plan(adapter, old)).sessionId).toBe(sessionId);
    expect((await plan(adapter, other)).sessionId).not.toBe(sessionId);
    expect(sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("passes over an ID the provider holds a record under and leaves that record", async () => {
    // Claude Code refuses `--session-id` for a session it holds, and resuming that record would
    // bring back another conversation's context (pli_4e58c4bb).
    const records = new Map([[old, HOSTED_TRANSCRIPT_BOUND_BYTES]]);
    const { adapter, removed } = provider(records);
    const first = (await plan(adapter, old)).sessionId;
    records.set(first, 0);
    const second = await plan(adapter, old);
    expect(second).toMatchObject({ continuation: "rotate", continues: old });
    expect([old, first]).not.toContain(second.sessionId);
    // Every launch passes over the same IDs, however many are held.
    expect((await plan(adapter, old)).sessionId).toBe(second.sessionId);
    records.set(second.sessionId, 10);
    expect([old, first, second.sessionId]).not.toContain((await plan(adapter, old)).sessionId);
    expect(removed).toEqual([]);
    expect(records.get(first)).toBe(0);
  });

  it("starts the next session under its derived ID where the provider keeps no records", async () => {
    const { adapter } = provider(new Map([[old, HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const { sessionId } = await plan(adapter, old);
    const without = { provider: "codex", capabilities: { resume: false } };
    expect(await plan(without as unknown as HostedSessionAdapter, old)).toEqual({
      continuation: null,
      sessionId,
      continues: undefined,
    });
  });
});

describe("a launch past the transcript bound (ADR-0821)", () => {
  it("rotates a resting session at the bound and continues it", async () => {
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    expect(await plan(adapter, "old")).toMatchObject({ continuation: "rotate", continues: "old" });
    expect(removed).toEqual([]);
  });

  it("resumes a resting session at the bound when its launcher does not carry the conversation", async () => {
    // A session host from before ADR-0821 keeps no conversation across a change of session ID,
    // so a new session would leave the old one's conversation behind and later remove its record.
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    expect(await plan(adapter, "old", { carried: false })).toEqual({
      continuation: "resume",
      sessionId: "old",
      continues: undefined,
    });
    expect(removed).toEqual([]);
  });

  it("keeps what a session continues while it runs or has not run yet", async () => {
    const { adapter, removed } = provider(new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]));
    const kept = { sessionId: "new", continues: "old" };
    expect(await plan(adapter, "new", { continues: "old", runs: () => true })).toEqual({
      continuation: "resume",
      ...kept,
    });
    expect(await plan(adapter, "new", { continues: "old" })).toEqual({
      continuation: "start",
      ...kept,
      context: CONTEXT_NOT_CARRIED.unsupported,
    });
    expect(removed).toEqual([]);
  });

  it("keeps the record of a continued session that still runs, and rotates no further meanwhile", async () => {
    // Another session host kept the old session when the new one started (pli_fe17f1dc).
    const records = new Map([
      ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
      ["new", HOSTED_TRANSCRIPT_BOUND_BYTES],
    ]);
    const { adapter, removed } = provider(records);
    const runs = (sessionId: string) => sessionId === "old";
    expect(await plan(adapter, "new", { continues: "old", runs })).toEqual({
      continuation: "resume",
      sessionId: "new",
      continues: "old",
    });
    expect(removed).toEqual([]);
  });

  it("keeps the record of a continued session a process names, though no session host claims it", async () => {
    // The provider outlived its killed session host (#2403's review).
    const { adapter, removed } = provider(
      new Map([
        ["old", 10],
        ["new", 10],
      ]),
    );
    const kept = { continuation: "resume", sessionId: "new", continues: "old" };
    const processNames = async (sessionId: string) => sessionId === "old";
    expect(await plan(adapter, "new", { continues: "old", processNames })).toEqual(kept);
    expect(removed).toEqual([]);
  });

  it("keeps the record and says so while the process table cannot be read", async () => {
    const { adapter, removed } = provider(
      new Map([
        ["old", 10],
        ["new", 10],
      ]),
    );
    const repositoryRoot = await repository();
    const processNames = async () => Promise.reject(new Error("ps"));
    const launch = { continues: "old", repositoryRoot };
    expect(await plan(adapter, "new", { ...launch, processNames })).toMatchObject({
      continuation: "resume",
      continues: "old",
    });
    expect(removed).toEqual([]);
    expect(await readHeldEffects(repositoryRoot)).toMatchObject([
      { effect: "provider_transcript_removal", reasonCode: "session_processes_unread" },
    ]);
    expect(await plan(adapter, "new", launch)).toMatchObject({ continues: undefined });
    expect(removed).toEqual(["old"]);
    expect(await readHeldEffects(repositoryRoot)).toEqual([]);
  });

  it("removes the continued record once the new session rested with a record of its own", async () => {
    const records = new Map([
      ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
      ["new", 10],
    ]);
    const { adapter, removed } = provider(records);
    const { notes, noteRemoval } = journal();
    expect(await plan(adapter, "new", { continues: "old", noteRemoval })).toEqual({
      continuation: "resume",
      sessionId: "new",
      continues: undefined,
    });
    expect(removed).toEqual(["old"]);
    expect([...records.keys()]).toEqual(["new"]);
    const removal = {
      workspaceId: "wsp_a",
      agentId: "agt_a",
      provider: "claude",
      sessionId: "old",
      continuedBy: "new",
      reason: "continued_session_rested",
      bytes: HOSTED_TRANSCRIPT_BOUND_BYTES,
    };
    expect(notes).toEqual([
      { step: "started", ...removal },
      { step: "removed", ...removal },
    ]);
  });

  it("notes the removal of what outlasted the continued record, whose size is then unknown", async () => {
    // Claude Code's own cleanup removes a transcript and leaves the session's directory.
    const { adapter, removed } = provider(new Map([["new", 10]]), new Set(), new Set(["old"]));
    const { notes, noteRemoval } = journal();
    await plan(adapter, "new", { continues: "old", noteRemoval });
    expect(removed).toEqual(["old"]);
    expect(notes).toMatchObject([
      { step: "started", sessionId: "old", continuedBy: "new", bytes: null },
      { step: "removed", sessionId: "old", continuedBy: "new", bytes: null },
    ]);
  });

  it("notes nothing for a continued session the provider keeps nothing of", async () => {
    const { adapter } = provider(new Map([["new", 10]]));
    const { notes, noteRemoval } = journal();
    expect(await plan(adapter, "new", { continues: "old", noteRemoval })).toMatchObject({
      continuation: "resume",
      continues: undefined,
    });
    expect(notes).toEqual([]);
  });

  it("removes nothing it could not note first, and holds the removal as debt", async () => {
    const repositoryRoot = await repository();
    const { adapter, removed } = provider(
      new Map([
        ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
        ["new", 10],
      ]),
    );
    const { noteRemoval } = journal("started");
    expect(await plan(adapter, "new", { continues: "old", noteRemoval, repositoryRoot })).toEqual({
      continuation: "resume",
      sessionId: "new",
      continues: "old",
    });
    expect(removed).toEqual([]);
    expect(await readHeldEffects(repositoryRoot)).toMatchObject([{ reasonCode: "removal_failed" }]);
  });

  it("holds a failed removal as Lervo debt, resumes instead of rotating, and clears it once removed", async () => {
    const repositoryRoot = await repository();
    const records = new Map([
      ["old", HOSTED_TRANSCRIPT_BOUND_BYTES],
      ["new", HOSTED_TRANSCRIPT_BOUND_BYTES],
    ]);
    const failing = new Set(["old"]);
    const { adapter } = provider(records, failing);
    const { notes, noteRemoval } = journal();
    const launch = { continues: "old", repositoryRoot, noteRemoval };
    expect(await plan(adapter, "new", launch)).toEqual({
      continuation: "resume",
      sessionId: "new",
      continues: "old",
    });
    expect(await readHeldEffects(repositoryRoot)).toMatchObject([
      {
        effect: "provider_transcript_removal",
        subject: providerSessionDigest("claude", "old"),
        reasonCode: "removal_failed",
        attempts: 1,
      },
    ]);

    failing.clear();
    expect(await plan(adapter, "new", launch)).toMatchObject({
      continuation: "rotate",
      continues: "new",
    });
    expect(await readHeldEffects(repositoryRoot)).toEqual([]);
    expect(notes.map((note) => note.step)).toEqual(["started", "failed", "started", "removed"]);
  });
});

describe("the context a session starts with past the bound (ADR-1168)", () => {
  /** A provider that can start a session from another's context, unless `carriable` says why not. */
  function carrying(
    records: Map<string, number>,
    carriable: () => Promise<boolean> = async () => true,
  ) {
    const { adapter } = provider(records);
    return Object.assign(adapter, {
      capabilities: { resume: true, continuesContext: true },
      contextCarriable: carriable,
    });
  }
  const full = () => new Map([["old", HOSTED_TRANSCRIPT_BOUND_BYTES]]);

  it("is the context of the session it continues, also when an earlier launch never ran", async () => {
    const rotated = await plan(carrying(full()), "old");
    expect(rotated).toMatchObject({ continuation: "rotate", context: CONTEXT_CARRIED });
    expect(newSessionStart(rotated, "Go on.")).toEqual({
      kind: "continue",
      from: "old",
      instruction: "Go on.",
    });
    const again = await plan(carrying(full()), "new", { continues: "old" });
    expect(again).toMatchObject({ continuation: "start", context: CONTEXT_CARRIED });
    expect(newSessionStart(again)).toEqual({ kind: "continue", from: "old" });
  });

  it.each([
    [
      "the record holds no compaction near its end",
      CONTEXT_NOT_CARRIED.uncompacted,
      () => carrying(full(), async () => false),
      {},
    ],
    [
      "the record cannot be read",
      CONTEXT_NOT_CARRIED.unreadable,
      () =>
        carrying(full(), async () => {
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        }),
      {},
    ],
    [
      "the conversation runs in a terminal",
      CONTEXT_NOT_CARRIED.terminal,
      () => carrying(full()),
      { mode: "cli" as const },
    ],
    ["the provider cannot", CONTEXT_NOT_CARRIED.unsupported, () => provider(full()).adapter, {}],
  ])("is none when %s, and the core's log says so", async (_when, code, adapter, launch) => {
    const planned = await plan(adapter(), "old", launch);
    expect(planned).toMatchObject({ continuation: "rotate", context: code });
    expect(newSessionStart(planned, "Go on.")).toEqual({ kind: "new", instruction: "Go on." });
    const log: string[] = [];
    reportContextNotCarried("new", planned.context, (line) => log.push(line));
    expect(log).toHaveLength(1);
    expect(log[0]).toContain(`earlier_context_not_carried (${code}): session new takes over`);
  });

  it("is none when the earlier record is gone", async () => {
    const planned = await plan(carrying(new Map()), "new", { continues: "old" });
    expect(planned).toMatchObject({ continuation: "start", context: CONTEXT_NOT_CARRIED.gone });
  });

  it("is no question for a session that resumes or continues none", async () => {
    expect(await plan(carrying(new Map([["new", 10]])), "new")).not.toHaveProperty("context");
    expect(await plan(carrying(new Map()), "new")).not.toHaveProperty("context");
  });
});

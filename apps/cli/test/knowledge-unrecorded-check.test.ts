// A check a gate decided and published whose record the knowledge store refused (pli_6de1981d):
// the checkout keeps it whole, and the next Lervo call there records it as it was decided.
import { execFileSync } from "node:child_process";
import { access, chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  knowledgeStoreDirectoryOf,
  openKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { readDocumentFreshnessUncheckedChanges } from "../../../packages/repository-knowledge/src/document-freshness-unchecked-store.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  knowledgeGateCheckRecord,
  LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
} from "../src/knowledge-action-gate.js";
import { checkKnowledgeAction } from "../src/knowledge-gate-check.js";
import { GATE_WORK_UNTIL_MS, runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { gateMarkerReplayNotice } from "../src/knowledge-gate-marker-replay.js";
import type { CheckClaim, CheckClaimOwner, CheckDecision } from "../src/knowledge-late-check.js";
import { leaveFailedOpenMarker } from "../src/knowledge-failed-open-marker.js";
import {
  keptCheckNotice,
  keptChecksReplayNotice,
  replayUnrecordedChecks,
} from "../src/knowledge-unrecorded-check.js";
import { repository, sessionStart, storeEvents } from "./knowledge-delivery-fixture.js";

const agentId = `agt_${"d".repeat(24)}`;
const session = "session-1";
const decidedAt = new Date("2026-12-01T09:00:00.000Z");
const nextCallAt = new Date("2026-12-01T09:05:00.000Z");
const CHECK_ID = "lervo-gate.AbCdEf0123";
/** The Git hook's watchdog acts on a published decision two seconds into its gate. */
const HOOK_DEADLINE_MS = 2_000;

const agentEnvironment = () => ({
  LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
  CLAUDE_CODE_SESSION_ID: session,
});
const checks = (root: string) => storeEvents(root, "knowledge.action.checked");
const marker = (root: string) => resolve(root, ".git/lervo/unrecorded-checks");
const aside = (root: string) => resolve(root, ".git/lervo/unrecorded-checks-unreadable");
/** What every replay says while kept checks are set aside, until the file is removed. */
const setAsideNotice =
  "Lervo could not record checks earlier gates kept (knowledge_kept_checks_unreadable); they are set aside in lervo/unrecorded-checks-unreadable under the checkout's Git directory. Remove that file once its checks are looked at.";

async function withStore<T>(
  root: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
): Promise<T> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** The replay's rejection, or a failure when it resolved. */
async function replayRejection(storage: KnowledgeStoreStorage, root: string): Promise<unknown> {
  return replayUnrecordedChecks(storage, root).then(
    (recorded) => expect.fail(`the replay recorded ${recorded} and rejected nothing`),
    (error: unknown) => error,
  );
}

async function keep(root: string, content: string): Promise<void> {
  await mkdir(resolve(root, ".git/lervo"), { recursive: true });
  await writeFile(marker(root), content);
}

async function launched(): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_knowledgedeliv1",
    branch: "lervo/enforcement",
    conversationMode: "cli",
    argumentDigest: sha256("arguments"),
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: "2026-12-01T08:00:00.000Z",
    agentId,
  });
}

/**
 * A claim the hook settles as `owner` that, once the gate has published its decision, takes the
 * store's write lock, so the gate's record waits out SQLite's busy timeout and fails. `release`
 * lets the next call write.
 */
async function claimThatLocksTheStore(root: string, owner: CheckClaimOwner) {
  const database = new DatabaseSync(join(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
  let published: CheckDecision["outcome"] | null = null;
  const claim: CheckClaim = {
    id: CHECK_ID,
    settle: async (decision) => {
      if (owner === "gate") published = decision.outcome;
      database.exec("BEGIN IMMEDIATE");
      return owner;
    },
    open: async () => true,
    published: () => published,
  };
  const release = () => {
    database.exec("ROLLBACK");
    database.close();
  };
  return { claim, release };
}

/** Takes the store's write lock at once, as another process that writes it does. */
async function lockedStore(root: string): Promise<() => void> {
  const database = new DatabaseSync(join(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
  database.exec("BEGIN IMMEDIATE");
  return () => {
    database.exec("ROLLBACK");
    database.close();
  };
}

async function check(root: string, now: Date, claim?: CheckClaim) {
  return checkKnowledgeAction({
    workingDirectory: root,
    action: "commit",
    enforcementPoint: "git_hook",
    environment: agentEnvironment(),
    now,
    ...(claim === undefined ? {} : { claim }),
  });
}

describe("what runs before the record, which waits for the store's one writer (pli_a46381fb)", () => {
  it.each(["gate", "hook"] as const)(
    "runs while another writer holds the store, and the record follows, when the %s settles",
    async (owner) => {
      const root = await repository(29);
      await launched();
      await sessionStart(root, "startup");
      const { claim, release } = await claimThatLocksTheStore(root, owner);
      let ran = 0;
      const checked = await checkKnowledgeAction({
        workingDirectory: root,
        action: "commit",
        enforcementPoint: "git_hook",
        environment: agentEnvironment(),
        now: decidedAt,
        claim,
        // The other writer lets go only here: a record tried first would wait it out and be kept.
        beforeRecord: async () => {
          ran += 1;
          release();
        },
      });
      expect(ran).toBe(1);
      expect(checked).toMatchObject({ recorded: true, kept: null });
      expect(await checks(root)).toHaveLength(1);
    },
    30_000,
  );

  it("runs before the markers earlier gates left are recorded", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    await leaveFailedOpenMarker(root, "commit", "git_hook", decidedAt, { cause: "deadline" });
    const release = await lockedStore(root);
    const checked = await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: agentEnvironment(),
      now: nextCallAt,
      // A replay tried first would wait the other writer out and fail.
      beforeRecord: async () => release(),
    });
    expect(checked).toMatchObject({ recorded: true, kept: null, replayFailure: null });
    expect((await checks(root)).map((payload) => payload.outcome)).toEqual([
      "failed_open",
      "allowed",
    ]);
  }, 30_000);

  it("runs before both when a late check finds that the launch records do not read", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    await leaveFailedOpenMarker(root, "commit", "git_hook", decidedAt, { cause: "deadline" });
    const records = hostedLaunchRecordsPath();
    const readable = await readFile(records);
    await writeFile(records, "{ not json");
    // The hook stopped waiting, so the commit runs; in time it would be refused.
    const { claim, release } = await claimThatLocksTheStore(root, "hook");
    let ran = 0;
    try {
      const checked = await checkKnowledgeAction({
        workingDirectory: root,
        action: "commit",
        enforcementPoint: "git_hook",
        environment: agentEnvironment(),
        now: nextCallAt,
        claim,
        // A replay or a record tried first would wait the other writer out and fail.
        beforeRecord: async () => {
          ran += 1;
          release();
        },
      });
      expect(checked).toMatchObject({
        outcome: "late",
        recorded: true,
        kept: null,
        replayFailure: null,
      });
    } finally {
      await writeFile(records, readable);
      if (ran === 0) release();
    }
    expect(ran).toBe(1);
    expect(await checks(root)).toHaveLength(2);
  }, 30_000);

  it("checks a commit's documents in time when it held an owner rule's deletion too late", async () => {
    const root = await repository(29);
    await sessionStart(root, "startup");
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
    const rule = `docs/instructions/generated/rule_${"a".repeat(24)}.md`;
    await mkdir(join(root, "docs/instructions/generated"), { recursive: true });
    await writeFile(join(root, rule), "# Use Korean.\n\nRespond in Korean.\n");
    git("add", rule);
    git("-c", "user.name=Someone", "-c", "user.email=a@example.com", "commit", "-qm", "docs: rule");
    git("rm", "-q", rule);
    // The hook stopped waiting and took the claim, so the commit runs.
    const claims = join(root, ".git/lervo/claims");
    await mkdir(claims, { recursive: true });
    await symlink("deadline", join(claims, CHECK_ID));
    const release = await lockedStore(root);
    try {
      expect(
        await runKnowledgeGate(
          ["--action", "commit", "--claim", join(claims, CHECK_ID)],
          { cwd: root, stdout: () => undefined, stderr: () => undefined },
          agentEnvironment(),
          decidedAt,
          performance.now() + GATE_WORK_UNTIL_MS,
        ),
      ).toBe(0);
      // This repository has no relation web; a check that waited for the writer has no time left.
      expect(await readDocumentFreshnessUncheckedChanges(root)).toMatchObject([
        { reasonCode: "relation_web_missing" },
      ]);
    } finally {
      release();
    }
  }, 30_000);

  it("checks a commit's documents in time when the gate could not decide", async () => {
    const root = await repository(29);
    await sessionStart(root, "startup");
    await writeFile(join(root, "staged.txt"), "a change to commit\n");
    execFileSync("git", ["-C", root, "add", "staged.txt"]);
    const release = await lockedStore(root);
    // A person's commit, whose check fails without a decision at its first read of the environment.
    let failed = false;
    const environment = new Proxy<NodeJS.ProcessEnv>(
      {},
      {
        get: () => {
          if (failed) return undefined;
          failed = true;
          throw new Error("the environment does not read");
        },
      },
    );
    try {
      const errors: string[] = [];
      expect(
        await runKnowledgeGate(
          ["--action", "commit"],
          { cwd: root, stdout: () => undefined, stderr: (text) => errors.push(text) },
          environment,
          decidedAt,
          performance.now() + GATE_WORK_UNTIL_MS,
        ),
      ).toBe(0);
      // This repository has no relation web; a check that waited for the writer has no time left.
      expect(await readDocumentFreshnessUncheckedChanges(root)).toMatchObject([
        { reasonCode: "relation_web_missing" },
      ]);
      expect(errors.join("")).toContain("relation_web_missing");
    } finally {
      release();
    }
  }, 30_000);
});

describe("a published check whose record the store refused (pli_6de1981d)", () => {
  it("keeps the decision past the hook's deadline, and the next call records it with its outcome", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    const { claim, release } = await claimThatLocksTheStore(root, "gate");
    const started = performance.now();
    let first;
    try {
      first = await check(root, decidedAt, claim);
    } finally {
      release();
    }
    // The hook acted on the published decision while the record was still waiting.
    expect(performance.now() - started).toBeGreaterThan(HOOK_DEADLINE_MS);
    expect(claim.published()).toBe("allowed");
    expect(first).toMatchObject({ outcome: "allowed", recorded: false });
    expect(first.kept).not.toBeNull();
    expect(keptCheckNotice(first.kept!.error)).toContain("knowledge_check_kept");
    expect(await checks(root)).toEqual([]);

    const next = await check(root, nextCallAt);
    expect(next).toMatchObject({ outcome: "allowed", recorded: true, kept: null });
    expect(next.replayFailure).toBeNull();
    const recorded = await checks(root);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
      action: "commit",
      enforcementPoint: "git_hook",
      outcome: "allowed",
      versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
      occurredAt: decidedAt.toISOString(),
    });
    expect(recorded[0]).not.toHaveProperty("failedOpenCause");
    expect(recorded[1]).toMatchObject({ occurredAt: nextCallAt.toISOString() });
    await expect(access(marker(root))).rejects.toThrow();
  }, 30_000);

  it("keeps a late check with who decided it, its check ID, and its late outcome", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    const { claim, release } = await claimThatLocksTheStore(root, "hook");
    let late;
    try {
      late = await check(root, decidedAt, claim);
    } finally {
      release();
    }
    expect(late).toMatchObject({ outcome: "late", recorded: false });
    expect(late.kept).not.toBeNull();

    await check(root, nextCallAt);
    expect((await checks(root))[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
      outcome: "failed_open",
      failedOpenCause: "deadline",
      checkId: CHECK_ID,
      lateOutcome: "allowed",
      occurredAt: decidedAt.toISOString(),
    });
  }, 30_000);

  it("records a kept check once when a replay meets it again", async () => {
    const root = await repository(29);
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    // As when the store took the record and then threw, or a replay stopped before the removal.
    await writeFile(marker(root), `${keptLine(root, "held")}\n`);
    await check(root, new Date("2026-12-01T09:05:00.000Z"));
    await writeFile(marker(root), `${keptLine(root, "held")}\n`);
    await check(root, new Date("2026-12-01T09:06:00.000Z"));
    expect(
      (await checks(root)).filter((event) => event.occurredAt === decidedAt.toISOString()),
    ).toHaveLength(1);
  });

  it("sets aside lines it cannot record and records the rest", async () => {
    const root = await repository(29);
    const unreadable = ["{ not json", keptLine(root, "maybe")];
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    await writeFile(
      marker(root),
      `${unreadable[0]}\n${keptLine(root, "held")}\n${unreadable[1]}\n`,
    );
    const next = await check(root, nextCallAt);
    expect(gateMarkerReplayNotice(next.replayFailure!)).toBe(setAsideNotice);
    expect(await checks(root)).toMatchObject([
      { action: "push", outcome: "held", occurredAt: decidedAt.toISOString() },
      { action: "commit", occurredAt: nextCallAt.toISOString() },
    ]);
    expect(await readFile(aside(root), "utf8")).toBe(`${unreadable.join("\n")}\n`);
    await expect(access(marker(root))).rejects.toThrow();
    // What was set aside is not read again, yet every call tells it while it is there, so a call
    // that could not tell it leaves it for the next (pli_6972bab6).
    const again = await check(root, new Date("2026-12-01T09:06:00.000Z"));
    expect(gateMarkerReplayNotice(again.replayFailure!)).toBe(setAsideNotice);
    expect(await checks(root)).toHaveLength(3);
    await rm(aside(root));
    expect((await check(root, new Date("2026-12-01T09:07:00.000Z"))).replayFailure).toBeNull();
  });

  it("keeps a line while the store fails, and a later call records it (pli_6972bab6)", async () => {
    const root = await repository(29);
    await keep(root, `${keptLine(root, "held")}\n`);
    await withStore(root, async (storage) => {
      // Another writer holds the store's write lock, so the record waits out the busy timeout.
      const lock = new DatabaseSync(join(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
      lock.exec("BEGIN IMMEDIATE");
      let failure: unknown;
      try {
        failure = await replayRejection(storage, root);
      } finally {
        lock.exec("ROLLBACK");
        lock.close();
      }
      expect(keptChecksReplayNotice(failure)).toContain("knowledge_kept_checks_replay_failed");
      await expect(access(aside(root))).rejects.toThrow();
      expect(await replayUnrecordedChecks(storage, root)).toBe(1);
    });
    expect(await checks(root)).toMatchObject([
      { action: "push", outcome: "held", occurredAt: decidedAt.toISOString() },
    ]);
    expect(await readdir(resolve(root, ".git/lervo"))).toEqual([]);
  }, 30_000);

  it("records once a check the store took on the gate's own attempt before it threw (pli_6972bab6)", async () => {
    const root = await repository(29);
    const kept = keptRecord(root, "held");
    await withStore(root, async (storage) => {
      // The gate's attempt, as recordOrKeepCheck makes it, reached the store; the gate kept it too.
      recordKnowledgeActionCheck(storage, kept.check, decidedAt);
      await keep(root, `${JSON.stringify(kept)}\n`);
      await replayUnrecordedChecks(storage, root);
    });
    expect(await checks(root)).toMatchObject([
      { action: "push", outcome: "held", occurredAt: decidedAt.toISOString() },
    ]);
    expect(await checks(root)).toHaveLength(1);
  });

  it("sets aside a line whose time is not the one the gate wrote (pli_6972bab6)", async () => {
    const root = await repository(29);
    // The same instant, but not as toISOString() writes it: it is not a line a gate leaves.
    const line = JSON.stringify({
      ...keptRecord(root, "held"),
      occurredAt: "2026-12-01T09:00:00Z",
    });
    await keep(root, `${line}\n`);
    await withStore(root, async (storage) =>
      expect(keptChecksReplayNotice(await replayRejection(storage, root))).toBe(setAsideNotice),
    );
    expect(await checks(root)).toEqual([]);
    expect(await readFile(aside(root), "utf8")).toBe(`${line}\n`);
  });

  it("reads a marker of 64 KiB and sets aside whole one byte larger (pli_6972bab6)", async () => {
    const root = await repository(29);
    const bound = 64 * 1024;
    // Empty lines pad a marker to an exact size; a replay skips them.
    const atBound = `${keptLine(root, "held")}\n`.padEnd(bound, "\n");
    const past = `${keptLine(root, "allowed")}\n`.padEnd(bound + 1, "\n");
    await withStore(root, async (storage) => {
      await keep(root, atBound);
      expect(await replayUnrecordedChecks(storage, root)).toBe(1);
      await keep(root, past);
      expect(keptChecksReplayNotice(await replayRejection(storage, root))).toBe(setAsideNotice);
    });
    expect(await checks(root)).toMatchObject([{ outcome: "held" }]);
    expect(await checks(root)).toHaveLength(1);
    expect(await readFile(aside(root), "utf8")).toBe(past);
  });

  it("tells the set-aside checks beside a failed-open marker that does not read, and after it reads (pli_6972bab6)", async () => {
    const root = await repository(29);
    await leaveFailedOpenMarker(root, "push", "git_hook", decidedAt, { cause: "deadline" });
    await keep(root, "{ not json\n");
    const directory = resolve(root, ".git/lervo");
    const failedOpenFiles = async () =>
      (await readdir(directory)).filter((name) => name.startsWith("failed-open"));
    const told = async (at: string) =>
      gateMarkerReplayNotice((await check(root, new Date(at))).replayFailure!);
    await chmod(resolve(directory, "failed-open"), 0o000);
    try {
      for (const at of ["2026-12-01T09:05:00.000Z", "2026-12-01T09:06:00.000Z"])
        expect(await told(at)).toBe(
          `Lervo could not replay the checks earlier gates could not finish (knowledge_failed_open_replay_failed, Error:EACCES); their marker stays for a later call. ${setAsideNotice}`,
        );
    } finally {
      for (const name of await failedOpenFiles()) await chmod(resolve(directory, name), 0o600);
    }
    expect(await told("2026-12-01T09:07:00.000Z")).toBe(setAsideNotice);
    expect(await failedOpenFiles()).toEqual([]);
  });
});

/** A marker line keeping an unmanaged push check decided at `decidedAt` with `outcome`. */
function keptLine(root: string, outcome: string): string {
  return JSON.stringify(keptRecord(root, outcome));
}

/** What a marker line keeps: an unmanaged push check decided at `decidedAt` with `outcome`. */
function keptRecord(root: string, outcome: string) {
  return {
    occurredAt: decidedAt.toISOString(),
    check: {
      ...knowledgeGateCheckRecord({
        decision: {
          outcome: "held",
          acknowledgedRuleSetDigest: null,
          currentRuleSetDigest: sha256("rules"),
        },
        actor: "unmanaged",
        providerSessionId: null,
        executionRoot: root,
        action: "push",
        enforcementPoint: "git_hook",
        versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        checkId: null,
        late: false,
      }),
      outcome,
    } as KnowledgeActionCheck,
  };
}

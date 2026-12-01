import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  acknowledgeConversationCleanup,
  type ConversationCleanupReport,
  REMOVED_RETENTION_MS,
  workstreamCopiesDirectory,
  workstreamCopyPath,
} from "../src/conversation-cleanup-report.js";
import {
  type ConversationSweep,
  type ConversationSweepInput,
  type ConversationSweepResult,
  everyConversationShown,
  noConversationShown,
  type RemovedConversation,
} from "../src/conversation-sweep-contract.js";
import {
  nextCheckOf,
  runConversationSweep,
  SWEEP_GAP_MS,
} from "../src/conversation-sweep-runner.js";

let directory: string;
let reportPath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-sweep-"));
  reportPath = join(directory, "conversation-cleanup.json");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const removedFix: RemovedConversation = {
  workspaceId: "wsp_fix",
  projectId: "prj_1",
  title: "Fix the footer",
  repositoryRoot: "/work/lervo",
  path: "/work/lervo-fix",
  branch: "lervo/fix-the-footer-1a2b3c",
  head: "0123456789abcdef0123456789abcdef01234567",
  branchDeleted: true,
  bytes: 1000,
  workstreamCopy: null,
};

function result(overrides: Partial<ConversationSweepResult> = {}): ConversationSweepResult {
  return {
    judgedBy: "pull_requests",
    pullRequestFailure: null,
    removed: [],
    kept: [],
    stoppedBy: null,
    nextCheckAt: null,
    waitingOnPullRequests: 0,
    stoppable: [],
    ...overrides,
  };
}

/** A sweep that answers `answer` and records each input it was given. */
function fakeSweep(
  answer: ConversationSweepResult | (() => Promise<ConversationSweepResult>),
  rulesVersion = 1,
): ConversationSweep & { inputs: ConversationSweepInput[] } {
  const inputs: ConversationSweepInput[] = [];
  return {
    rulesVersion,
    inputs,
    sweep: async (input) => {
      inputs.push(input);
      return typeof answer === "function" ? answer() : answer;
    },
  };
}

async function report(): Promise<ConversationCleanupReport> {
  return JSON.parse(await readFile(reportPath, "utf8")) as ConversationCleanupReport;
}

const at = (iso: string) => () => new Date(iso);
const withGh = async () => "/opt/homebrew/bin/gh";

describe("runConversationSweep", () => {
  it("records a finished sweep with each removal's restore command and the gap after it", async () => {
    const sweep = fakeSweep(result({ removed: [removedFix], nextCheckAt: "2026-12-01T13:00:00Z" }));
    const outcome = await runConversationSweep(sweep, {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T12:00:00Z"),
      locateGh: withGh,
    });
    expect(outcome).toMatchObject({ status: "swept" });
    expect(sweep.inputs[0]).toMatchObject({
      dryRun: false,
      isShown: expect.any(Function),
      limit: 20,
      gh: "/opt/homebrew/bin/gh",
      deadline: new Date("2026-12-01T12:05:00Z"),
    });
    const written = await report();
    expect(written).toMatchObject({
      rulesVersion: 1,
      startedAt: "2026-12-01T12:00:00.000Z",
      lastRunAt: "2026-12-01T12:00:00.000Z",
      nextCheckAt: "2026-12-01T13:00:00Z",
      lastRun: { caller: "application_serve", judgedBy: "pull_requests", bytesFreed: 1000 },
      notices: {},
    });
    expect(written.removed[0]?.restore).toBe(
      "git -C '/work/lervo' worktree add --detach '/work/lervo-fix' '0123456789abcdef0123456789abcdef01234567'",
    );

    // Within the gap a resident's sweep does nothing; the owner's own sweep passes no gap.
    const early = fakeSweep(result());
    const open = new Set<string>();
    await expect(
      runConversationSweep(early, {
        caller: "knowledge_host_worker",
        isShown: noConversationShown,
        reportPath,
        now: at("2026-12-01T12:10:00Z"),
        locateGh: withGh,
      }),
    ).resolves.toEqual({ status: "not_due", dueAt: "2026-12-01T12:30:00.000Z" });
    expect(early.inputs).toHaveLength(0);
    await expect(
      runConversationSweep(early, {
        caller: "cli",
        isShown: async (workspaceId) => open.has(workspaceId),
        minimumGapMs: 0,
        reportPath,
        now: at("2026-12-01T12:10:00Z"),
        locateGh: withGh,
      }),
    ).resolves.toMatchObject({ status: "swept" });
    // The sweep asks what the ADE shows now, not what it showed when the sweep began.
    const isShown = early.inputs[0]!.isShown;
    await expect(isShown("wsp_open")).resolves.toBe(false);
    open.add("wsp_open");
    await expect(isShown("wsp_open")).resolves.toBe(true);
  });

  it("lets one sweep run on a host at a time", async () => {
    let release: (value: ConversationSweepResult) => void = () => undefined;
    const held = new Promise<ConversationSweepResult>((resolve) => (release = resolve));
    const first = runConversationSweep(
      fakeSweep(() => held),
      { caller: "application_serve", isShown: noConversationShown, reportPath, locateGh: withGh },
    );
    // Let the first sweep take the lock and reach its sweep before the second tries.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const startedAt = await readFile(reportPath, "utf8").catch(() => "");
      if (startedAt.includes("startedAt")) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const second = fakeSweep(result());
    await expect(
      runConversationSweep(second, {
        caller: "knowledge_host_worker",
        isShown: noConversationShown,
        reportPath,
        minimumGapMs: 0,
        locateGh: withGh,
      }),
    ).resolves.toEqual({ status: "busy" });
    expect(second.inputs).toHaveLength(0);
    release(result());
    await expect(first).resolves.toMatchObject({ status: "swept" });
  });

  it("never sweeps with rules older than the ones that swept the host, and says so once", async () => {
    await runConversationSweep(fakeSweep(result(), 2), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T12:00:00Z"),
      locateGh: withGh,
    });
    const older = fakeSweep(result({ removed: [removedFix] }), 1);
    for (const now of ["2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z"])
      await expect(
        runConversationSweep(older, {
          caller: "knowledge_host_worker",
          isShown: noConversationShown,
          reportPath,
          now: at(now),
          locateGh: withGh,
        }),
      ).resolves.toEqual({ status: "older_rules", reportRulesVersion: 2 });
    expect(older.inputs).toHaveLength(0);
    const written = await report();
    expect(written.rulesVersion).toBe(2);
    expect(written.notices.older_rules).toEqual({
      since: "2026-12-01T13:00:00.000Z",
      lastSeenAt: "2026-12-01T14:00:00.000Z",
      detail: "rules_1",
    });

    // A sweep with the current rules settles the notice.
    await runConversationSweep(fakeSweep(result(), 2), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T15:00:00Z"),
      locateGh: withGh,
    });
    expect((await report()).notices.older_rules).toBeUndefined();
  });

  it("judges by the default branch without gh and keeps one notice until gh is found", async () => {
    const noGh = async () => null;
    for (const now of ["2026-12-01T12:00:00Z", "2026-12-01T13:00:00Z"])
      await runConversationSweep(fakeSweep(result({ judgedBy: "main_only" })), {
        caller: "knowledge_host_worker",
        isShown: noConversationShown,
        reportPath,
        now: at(now),
        locateGh: noGh,
      });
    const written = await report();
    expect(written.lastRun?.judgedBy).toBe("main_only");
    expect(written.notices).toEqual({
      gh_missing: {
        since: "2026-12-01T12:00:00.000Z",
        lastSeenAt: "2026-12-01T13:00:00.000Z",
        detail: null,
      },
    });

    await runConversationSweep(
      fakeSweep(result({ judgedBy: "main_only", pullRequestFailure: "gh_failed" })),
      {
        caller: "knowledge_host_worker",
        isShown: noConversationShown,
        reportPath,
        now: at("2026-12-01T14:00:00Z"),
        locateGh: withGh,
      },
    );
    expect(Object.keys((await report()).notices)).toEqual(["gh_failed"]);

    await runConversationSweep(fakeSweep(result()), {
      caller: "knowledge_host_worker",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T15:00:00Z"),
      locateGh: withGh,
    });
    expect((await report()).notices).toEqual({});
  });

  it("tells a sweep that died from one still running, and a failed one from a finished one", async () => {
    const failing = fakeSweep(async () => {
      throw Object.assign(new Error("git exploded at /secret/path"), { code: "git_failed" });
    });
    await expect(
      runConversationSweep(failing, {
        caller: "application_serve",
        isShown: noConversationShown,
        reportPath,
        now: at("2026-12-01T12:00:00Z"),
        locateGh: withGh,
      }),
    ).resolves.toEqual({ status: "failed", startedAt: "2026-12-01T12:00:00.000Z" });
    let written = await report();
    expect(written.notices.sweep_failed?.detail).toBe("git_failed");
    expect(written.lastRunAt).toBeNull();

    // A sweep that started and never finished counts toward the gap, then shows as interrupted.
    await expect(
      runConversationSweep(fakeSweep(result()), {
        caller: "application_serve",
        isShown: noConversationShown,
        reportPath,
        now: at("2026-12-01T12:20:00Z"),
        locateGh: withGh,
      }),
    ).resolves.toMatchObject({ status: "not_due" });
    await runConversationSweep(fakeSweep(result()), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at(new Date(Date.parse("2026-12-01T12:00:00Z") + SWEEP_GAP_MS).toISOString()),
      locateGh: withGh,
    });
    written = await report();
    expect(written.notices.sweep_failed).toBeUndefined();
    expect(written.notices.sweep_interrupted?.since).toBe("2026-12-01T12:30:00.000Z");

    // The owner's acknowledgement clears the interruption and the removals seen so far.
    await acknowledgeConversationCleanup(reportPath, new Date("2026-12-01T13:00:00Z"));
    written = await report();
    expect(written.notices.sweep_interrupted).toBeUndefined();
    expect(written.acknowledgedAt).toBe("2026-12-01T13:00:00.000Z");
  });

  it("writes nothing on a dry run, so the next sweep is still due", async () => {
    const sweep = fakeSweep(result({ removed: [removedFix] }));
    await expect(
      runConversationSweep(sweep, {
        caller: "cli",
        isShown: noConversationShown,
        dryRun: true,
        reportPath,
        locateGh: withGh,
      }),
    ).resolves.toMatchObject({ status: "swept", result: { removed: [removedFix] } });
    expect(sweep.inputs[0]?.dryRun).toBe(true);
    await expect(readFile(reportPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never sweeps over a report it cannot read, and never writes over it", async () => {
    await writeFile(reportPath, "{ not json");
    const sweep = fakeSweep(result({ removed: [removedFix] }));
    await expect(
      runConversationSweep(sweep, {
        caller: "application_serve",
        isShown: noConversationShown,
        reportPath,
        locateGh: withGh,
      }),
    ).resolves.toEqual({ status: "report_unreadable" });
    expect(sweep.inputs).toHaveLength(0);
    await expect(readFile(reportPath, "utf8")).resolves.toBe("{ not json");
  });

  it("keeps each removal 30 days, and a kept conversation's first time for its reason", async () => {
    const kept = {
      workspaceId: "wsp_env",
      projectId: "prj_1",
      title: "Keep the env",
      path: "/work/lervo-env",
      reason: "ignored_files" as const,
      bytes: 10,
    };
    const start = Date.parse("2026-11-01T00:00:00Z");
    await runConversationSweep(fakeSweep(result({ removed: [removedFix], kept: [kept] })), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => new Date(start),
      locateGh: withGh,
    });
    await runConversationSweep(fakeSweep(result({ kept: [kept] })), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => new Date(start + REMOVED_RETENTION_MS - 1),
      locateGh: withGh,
    });
    let written = await report();
    expect(written.removed).toHaveLength(1);
    expect(written.kept).toEqual([{ ...kept, since: "2026-11-01T00:00:00.000Z" }]);

    await runConversationSweep(fakeSweep(result()), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => new Date(start + REMOVED_RETENTION_MS + SWEEP_GAP_MS),
      locateGh: withGh,
    });
    written = await report();
    expect(written.removed).toEqual([]);
    expect(written.kept).toEqual([]);
  });

  it("hands the sweep the copies directory, restores a copy with its worktree, and drops it at 30 days", async () => {
    const copy = workstreamCopyPath(reportPath, "wsp_fix");
    const sweep = fakeSweep(async () => {
      await mkdir(workstreamCopiesDirectory(reportPath), { recursive: true });
      await writeFile(copy, "{}\n");
      return result({
        removed: [
          {
            ...removedFix,
            branchDeleted: false,
            workstreamCopy: { path: copy, contentHash: `sha256:${"0".repeat(64)}` },
          },
        ],
      });
    });
    const start = Date.parse("2026-11-01T00:00:00Z");
    await runConversationSweep(sweep, {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => new Date(start),
      locateGh: withGh,
    });
    expect(sweep.inputs[0]?.workstreamCopies).toBe(workstreamCopiesDirectory(reportPath));
    expect((await report()).removed[0]?.restore).toBe(
      "git -C '/work/lervo' worktree add '/work/lervo-fix' 'lervo/fix-the-footer-1a2b3c'" +
        " && mkdir -p '/work/lervo-fix/.lervo/state/workstreams'" +
        ` && cp '${copy}' '/work/lervo-fix/.lervo/state/workstreams/current.json'`,
    );

    await runConversationSweep(fakeSweep(result()), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => new Date(start + REMOVED_RETENTION_MS + SWEEP_GAP_MS),
      locateGh: withGh,
    });
    expect((await report()).removed).toEqual([]);
    await expect(readFile(copy, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("records each removal as the sweep reports it, so one that dies afterwards still shows", async () => {
    const other = { ...removedFix, workspaceId: "wsp_other", title: "Other" };
    const dies: ConversationSweep = {
      rulesVersion: 1,
      sweep: async (input) => {
        await input.onRemoved(removedFix);
        throw Object.assign(new Error("lost"), { code: "git_failed" });
      },
    };
    await expect(
      runConversationSweep(dies, {
        caller: "application_serve",
        isShown: noConversationShown,
        reportPath,
        now: at("2026-12-01T12:00:00Z"),
        locateGh: withGh,
      }),
    ).resolves.toMatchObject({ status: "failed" });
    let written = await report();
    expect(written.removed.map((entry) => entry.workspaceId)).toEqual(["wsp_fix"]);
    expect(written.notices.sweep_failed?.detail).toBe("git_failed");

    // A removal reported both ways is recorded once; one only in the result is still recorded.
    const reports: ConversationSweep = {
      rulesVersion: 1,
      sweep: async (input) => {
        await input.onRemoved(other);
        return result({ removed: [other, { ...other, workspaceId: "wsp_late" }] });
      },
    };
    await runConversationSweep(reports, {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T13:00:00Z"),
      locateGh: withGh,
    });
    written = await report();
    expect(written.removed.map((entry) => entry.workspaceId)).toEqual([
      "wsp_fix",
      "wsp_other",
      "wsp_late",
    ]);
  });

  it("never reports a removal on a dry run", async () => {
    const dry: ConversationSweep = {
      rulesVersion: 1,
      sweep: async (input) => {
        await input.onRemoved(removedFix);
        return result({ removed: [removedFix] });
      },
    };
    await runConversationSweep(dry, {
      caller: "cli",
      isShown: noConversationShown,
      dryRun: true,
      reportPath,
      locateGh: withGh,
    });
    await expect(readFile(reportPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("looks again within 6 hours while a conversation waits only on a pull request", async () => {
    const start = new Date("2026-12-01T12:00:00Z");
    expect(nextCheckOf(result(), start)).toBeNull();
    expect(nextCheckOf(result({ waitingOnPullRequests: 2 }), start)).toBe(
      "2026-12-01T18:00:00.000Z",
    );
    // An earlier deadline of its own stays.
    expect(
      nextCheckOf(
        result({ waitingOnPullRequests: 1, nextCheckAt: "2026-12-01T13:00:00.000Z" }),
        start,
      ),
    ).toBe("2026-12-01T13:00:00.000Z");
    await runConversationSweep(fakeSweep(result({ waitingOnPullRequests: 1 })), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: () => start,
      locateGh: withGh,
    });
    expect((await report()).nextCheckAt).toBe("2026-12-01T18:00:00.000Z");
  });

  it("reports a removal once when the next sweep reports it again while settling its mark", async () => {
    const again: ConversationSweep = {
      rulesVersion: 1,
      sweep: async (input) => {
        await input.onRemoved(removedFix);
        return result({ removed: [removedFix] });
      },
    };
    for (const now of ["2026-12-01T12:00:00Z", "2026-12-01T13:00:00Z"])
      await runConversationSweep(again, {
        caller: "application_serve",
        isShown: noConversationShown,
        reportPath,
        now: at(now),
        locateGh: withGh,
      });
    expect((await report()).removed.map((entry) => entry.removedAt)).toEqual([
      "2026-12-01T12:00:00.000Z",
    ]);
    // The same workspace removed again at another commit, after a restore, is a new removal.
    const later = { ...removedFix, head: "fedcba9876543210fedcba9876543210fedcba98" };
    await runConversationSweep(fakeSweep(result({ removed: [later] })), {
      caller: "application_serve",
      isShown: noConversationShown,
      reportPath,
      now: at("2026-12-01T14:00:00Z"),
      locateGh: withGh,
    });
    expect((await report()).removed).toHaveLength(2);
  });

  it("hands a caller that cannot know what the ADE shows a lookup that keeps every conversation", async () => {
    const sweep = fakeSweep(result());
    await runConversationSweep(sweep, {
      caller: "cli",
      isShown: everyConversationShown,
      reportPath,
      locateGh: withGh,
    });
    const isShown = sweep.inputs[0]!.isShown;
    await expect(Promise.all(["wsp_a", "wsp_b"].map((id) => isShown(id)))).resolves.toEqual([
      true,
      true,
    ]);
  });
});

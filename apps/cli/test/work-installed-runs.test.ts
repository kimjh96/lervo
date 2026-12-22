import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ROLE_CHECK_REASONS } from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";

import { INSTALL_MARKER, installedCliIdentity } from "../src/installed-cli-identity.js";
import { checkWorkArguments, parseWorkArguments } from "../src/work-command-arguments.js";
import {
  commandWordsOf,
  runInstalledWork,
  type InstalledWorkPorts,
} from "../src/work-installed-command.js";
import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";

import type { Context } from "../src/work-command-moves.js";
import { installedCheckOf, installedItemOf } from "../src/work-installed-item.js";
import { INSTALLED_RUN_REASONS } from "../src/work-installed-reader.js";
import {
  readInstalledRuns,
  recordInstalledRun,
  WORK_INSTALLED_RUNS_DIRECTORY,
  type InstalledRun,
} from "../src/work-installed-runs.js";
import {
  judgeWorkRoleChecks,
  workRoleCheckPorts,
  type WorkRoleCheckPorts,
} from "../src/work-role-checks.js";

const ITEM = `pli_${"1".repeat(24)}`;
const OTHER_ITEM = `pli_${"2".repeat(24)}`;
const WORK_COMMIT = "a".repeat(40);
const OLD_BUILD = "b".repeat(40);
const NEW_BUILD = "c".repeat(40);

const directories: string[] = [];
async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-installed-runs-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

const run = (overrides: Partial<InstalledRun> = {}): InstalledRun => ({
  at: "2026-12-19T06:00:00.000Z",
  itemId: ITEM,
  checkId: "core.installed-run",
  agentId: "agt_noel",
  product: "cli",
  version: "0.103.0",
  tag: "v0.103.0",
  revision: NEW_BUILD,
  command: ["knowledge", "query"],
  argumentsDigest: "d".repeat(64),
  exitCode: 0,
  signal: null,
  durationMs: 120,
  ...overrides,
});

describe("installedCliIdentity (ADR-0851)", () => {
  async function installWith(marker: unknown): Promise<string> {
    const install = await temporary();
    const dist = join(install, "node_modules", "@lervo", "cli", "dist");
    await mkdir(dist, { recursive: true });
    await writeFile(join(dist, "bin.js"), "");
    if (marker !== undefined)
      await writeFile(join(install, INSTALL_MARKER), JSON.stringify(marker));
    return join(dist, "bin.js");
  }

  it("reads the release and revision from the marker above the running entry", async () => {
    const entry = await installWith({ tag: "v0.103.0", commit: NEW_BUILD });
    await expect(installedCliIdentity(entry, "0.103.0")).resolves.toEqual({
      installed: true,
      identity: { version: "0.103.0", tag: "v0.103.0", revision: NEW_BUILD },
    });
  });

  it("is no installed release without a marker, or with one for another version", async () => {
    const unmarked = await installedCliIdentity(await installWith(undefined), "0.103.0");
    expect(unmarked.installed).toBe(false);
    const other = await installWith({ tag: "v0.102.11", commit: NEW_BUILD });
    await expect(installedCliIdentity(other, "0.103.0")).resolves.toMatchObject({
      installed: false,
      reason: expect.stringContaining("does not name v0.103.0"),
    });
    const short = await installWith({ tag: "v0.103.0", commit: "975384b24078" });
    expect((await installedCliIdentity(short, "0.103.0")).installed).toBe(false);
  });
});

describe("the installed run store (ADR-0851)", () => {
  it("keeps each item's runs apart, owner-only, and counts a line that does not read", async () => {
    const root = await temporary();
    await recordInstalledRun(root, run());
    await recordInstalledRun(root, run({ exitCode: 1, at: "2026-12-19T06:05:00.000Z" }));
    await recordInstalledRun(root, run({ itemId: OTHER_ITEM }));
    const file = join(root, WORK_INSTALLED_RUNS_DIRECTORY, `${ITEM}.jsonl`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await writeFile(file, `${await readFile(file, "utf8")}{"broken"\n`);
    const read = await readInstalledRuns(root, ITEM);
    expect(read.runs.map((entry) => entry.exitCode)).toEqual([0, 1]);
    expect(read.skipped).toBe(1);
    await expect(readInstalledRuns(root, `pli_${"3".repeat(24)}`)).resolves.toEqual({
      runs: [],
      skipped: 0,
    });
  });

  it("keeps only the latest runs of a file past its bound", async () => {
    const root = await temporary();
    for (let index = 0; index < 200; index += 1)
      await recordInstalledRun(root, run({ durationMs: index }));
    const { runs } = await readInstalledRuns(root, ITEM);
    expect(runs.length).toBeLessThanOrEqual(200);
    expect(runs.length).toBeGreaterThanOrEqual(50);
    expect(runs.at(-1)?.durationMs).toBe(199);
    const file = join(root, WORK_INSTALLED_RUNS_DIRECTORY, `${ITEM}.jsonl`);
    expect((await stat(file)).size).toBeLessThanOrEqual(64 * 1024);
  });

  it("removes an item file no run was added to within the retention when a file is created", async () => {
    const root = await temporary();
    await recordInstalledRun(root, run());
    const old = join(root, WORK_INSTALLED_RUNS_DIRECTORY, `${ITEM}.jsonl`);
    const longAgo = new Date(Date.parse("2026-12-19T06:00:00.000Z") - 91 * 24 * 3600 * 1000);
    await utimes(old, longAgo, longAgo);
    await recordInstalledRun(root, run({ itemId: OTHER_ITEM }));
    await expect(readInstalledRuns(root, ITEM)).resolves.toEqual({ runs: [], skipped: 0 });
    expect((await readInstalledRuns(root, OTHER_ITEM)).runs).toHaveLength(1);
  });

  it("refuses to read a file it did not bound", async () => {
    const root = await temporary();
    await mkdir(join(root, WORK_INSTALLED_RUNS_DIRECTORY), { recursive: true });
    await writeFile(
      join(root, WORK_INSTALLED_RUNS_DIRECTORY, `${ITEM}.jsonl`),
      "x".repeat(200 * 1024),
    );
    await expect(readInstalledRuns(root, ITEM)).rejects.toThrow(/at most/u);
  });
});

const INSTALLED_CHECK: RoleEvaluationCheck = {
  checkId: "core.installed-run",
  category: "installed_app",
  method: "deterministic",
  requirement: "The installed CLI runs the change.",
  verificationSuiteId: null,
  evidenceRequired: true,
};

function ports(
  runs: readonly InstalledRun[],
  holds: WorkRoleCheckPorts["holds"] = async (_commit, revision) => revision === NEW_BUILD,
  skipped = 0,
): WorkRoleCheckPorts {
  return {
    roleOf: async () => "core-engineer",
    checksOf: async () => [INSTALLED_CHECK],
    installedRuns: async () => ({ runs, skipped }),
    holds,
    testRuns: async () => ({ runs: [], skipped: 0 }),
    fullCommit: async (commit) => commit,
  };
}

const judge = async (commit: string | null, checkPorts: WorkRoleCheckPorts) =>
  (await judgeWorkRoleChecks({ agentId: "agt_noel", itemId: ITEM, commit }, checkPorts)).checks[0]!;

describe("the installed_app reader (ADR-0851)", () => {
  it("is unknown without a commit, without a recorded run, and with runs before the commit", async () => {
    expect(await judge(null, ports([run()]))).toMatchObject({
      status: "unknown",
      reason: INSTALLED_RUN_REASONS.noCommit,
    });
    expect(await judge(WORK_COMMIT, ports([]))).toMatchObject({
      status: "unknown",
      reason: INSTALLED_RUN_REASONS.unrecorded,
    });
    const before = await judge(WORK_COMMIT, ports([run({ revision: OLD_BUILD })]));
    expect(before).toMatchObject({
      status: "unknown",
      reason: INSTALLED_RUN_REASONS.beforeCommit,
      evidence: [],
    });
    expect(before.detail).toContain("none holding aaaaaaaaaaaa");
  });

  it("judges on the latest run of a release that holds the commit", async () => {
    const passed = await judge(
      WORK_COMMIT,
      ports([
        run({ exitCode: 1 }),
        run({ at: "2026-12-19T06:10:00.000Z" }),
        run({ revision: OLD_BUILD, exitCode: 1, at: "2026-12-19T06:20:00.000Z" }),
      ]),
    );
    expect(passed).toMatchObject({
      status: "passed",
      reason: INSTALLED_RUN_REASONS.passed,
      evidence: [
        {
          ref: `installed-run:${ITEM}@2026-12-19T06:10:00.000Z`,
          said: "lervo knowledge query on v0.103.0 (cccccccccccc) exited 0",
        },
      ],
    });
    const failed = await judge(
      WORK_COMMIT,
      ports([run(), run({ exitCode: null, signal: "SIGTERM" })]),
    );
    expect(failed).toMatchObject({ status: "failed", reason: INSTALLED_RUN_REASONS.failed });
    expect(failed.evidence[0]?.said).toContain("ended by SIGTERM");
  });

  // Bora on #1886 (273c9acc7): every installed_app check took the same verdict, and the latest run
  // of any command decided it; a run is now evidence only for the check it was recorded under.
  it("judges each check on the runs recorded for it, never on a run for another check", async () => {
    const ade: RoleEvaluationCheck = {
      ...INSTALLED_CHECK,
      checkId: "ade.opens-conversation",
      requirement: "The installed ADE opens a conversation.",
    };
    const both: WorkRoleCheckPorts = {
      ...ports([
        run({ command: [] }),
        run({ checkId: "core.other-run", exitCode: 1, at: "2026-12-19T06:10:00.000Z" }),
      ]),
      checksOf: async () => [INSTALLED_CHECK, ade],
    };
    const { checks } = await judgeWorkRoleChecks(
      { agentId: "agt_noel", itemId: ITEM, commit: WORK_COMMIT },
      both,
    );
    expect(
      checks.map(({ checkId, status, reason, detail }) => [checkId, status, reason, detail]),
    ).toEqual([
      [
        "core.installed-run",
        "passed",
        INSTALLED_RUN_REASONS.passed,
        "1 run(s) recorded for other checks",
      ],
      [
        "ade.opens-conversation",
        "unknown",
        INSTALLED_RUN_REASONS.unrecorded,
        "2 run(s) recorded for other checks",
      ],
    ]);
  });

  it("reads the work's runs once for all its checks", async () => {
    const installedRuns = vi.fn(async () => ({ runs: [run()], skipped: 0 }));
    await judgeWorkRoleChecks(
      { agentId: "agt_noel", itemId: ITEM, commit: WORK_COMMIT },
      { ...ports([]), installedRuns, checksOf: async () => [INSTALLED_CHECK, INSTALLED_CHECK] },
    );
    expect(installedRuns).toHaveBeenCalledTimes(1);
  });

  it("says unread lines, and is unreadable when Git cannot tell", async () => {
    const counted = await judge(WORK_COMMIT, ports([], undefined, 2));
    expect(counted).toMatchObject({
      reason: INSTALLED_RUN_REASONS.unrecorded,
      detail: "2 recorded line(s) did not read",
    });
    const unreadable = await judge(
      WORK_COMMIT,
      ports([run()], async () => {
        throw new Error("git exited with 128");
      }),
    );
    expect(unreadable).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.unreadable,
      detail: "git exited with 128",
    });
  });
});

describe("whether a release holds the commit, by Git (ADR-0851)", () => {
  it("holds an ancestor, not a later commit, and throws for a commit Git does not know", async () => {
    const root = await temporary();
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    git("init", "-q");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "a",
    );
    const first = git("rev-parse", "HEAD");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "b",
    );
    const second = git("rev-parse", "HEAD");
    const { holds } = workRoleCheckPorts(root);
    await expect(holds(first, second)).resolves.toBe(true);
    await expect(holds(second, first)).resolves.toBe(false);
    await expect(holds("e".repeat(40), second)).rejects.toThrow();
  });
});

describe("lervo work installed (ADR-0851)", () => {
  function workPorts(overrides: Partial<InstalledWorkPorts> = {}) {
    const recorded: InstalledRun[] = [];
    const times = [new Date("2026-12-19T06:00:00.000Z"), new Date("2026-12-19T06:00:01.500Z")];
    const value: InstalledWorkPorts = {
      identity: async () => ({
        installed: true,
        identity: { version: "0.103.0", tag: "v0.103.0", revision: NEW_BUILD },
      }),
      run: vi.fn(async () => ({ exitCode: 0, signal: null })),
      record: async (_root, entry) => void recorded.push(entry),
      now: () => times.shift() ?? new Date("2026-12-19T06:00:02.000Z"),
      ...overrides,
    };
    return { value, recorded };
  }
  const input = (program: string[]) => ({
    root: "/r",
    agentId: "agt_noel",
    itemId: ITEM,
    checkId: "core.installed-run",
    program,
  });

  it("records the run with its release, revision, command words, and how it ended", async () => {
    const { value, recorded } = workPorts();
    const program = ["knowledge", "query", "private words", "--json"];
    const { run: kept, text } = await runInstalledWork(input(program), value);
    expect(value.run).toHaveBeenCalledWith(program);
    expect(recorded).toEqual([kept]);
    expect(kept).toMatchObject({
      at: "2026-12-19T06:00:00.000Z",
      tag: "v0.103.0",
      revision: NEW_BUILD,
      checkId: "core.installed-run",
      command: ["knowledge", "query"],
      exitCode: 0,
      durationMs: 1500,
    });
    expect(JSON.stringify(kept)).not.toContain("private words");
    expect(text).toBe(
      `Recorded for core.installed-run of ${ITEM}: lervo knowledge query on v0.103.0 (cccccccccccc) exited 0 (installed-run:${ITEM}@2026-12-19T06:00:00.000Z).\n`,
    );
  });

  it("runs nothing when this lervo is not an installed release", async () => {
    const { value, recorded } = workPorts({
      identity: async () => ({ installed: false, reason: "no marker" }),
    });
    await expect(runInstalledWork(input(["--version"]), value)).rejects.toMatchObject({
      code: "work_installed_unknown",
    });
    expect(value.run).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it("says a run that could not be recorded apart from the run", async () => {
    const { value } = workPorts({
      record: async () => {
        throw new Error("disk full");
      },
    });
    await expect(runInstalledWork(input(["status"]), value)).rejects.toMatchObject({
      code: "work_installed_unrecorded",
      message: expect.stringContaining("disk full"),
    });
  });

  it("keeps at most three leading lowercase words", () => {
    expect(commandWordsOf(["work", "done", "pli_x", "--json"])).toEqual(["work", "done"]);
    expect(commandWordsOf(["a", "b", "c", "d"])).toEqual(["a", "b", "c"]);
    expect(commandWordsOf(["--version"])).toEqual([]);
  });

  it("takes --check, no --json, and no option of another action", () => {
    const check = (args: string[]) => {
      const { values, positionals } = parseWorkArguments(args);
      checkWorkArguments(positionals[0], positionals, values);
    };
    expect(() => check(["installed", ITEM, "--check", "a", "--json"])).toThrow(/no --json/u);
    expect(() => check(["installed", "--commit", WORK_COMMIT])).toThrow(/no --commit/u);
    expect(() => check(["installed", ITEM])).toThrow(/takes --check/u);
    expect(() => check(["installed", ITEM, "--check", "core.installed-run"])).not.toThrow();
  });
});

describe("the work an installed run is recorded for (ADR-0851)", () => {
  const REVIEW = `pli_${"4".repeat(24)}`;
  const record = (itemId: string, reviews: string | null) =>
    ({ itemId, reviews, worker: { kind: "agent", agentId: "agt_noel" } }) as unknown as WorkRecord;
  const ledger = (...records: WorkRecord[]) =>
    ({ records: new Map(records.map((entry) => [entry.itemId, entry])) }) as unknown as WorkLedger;
  const context = (item: string) => ({ item }) as unknown as Context;

  it("records a reviewer's run for the work the review reviews", () => {
    const held = ledger(record(ITEM, null), record(REVIEW, ITEM));
    expect(installedItemOf(context(REVIEW), held, ["--version"]).itemId).toBe(ITEM);
    expect(installedItemOf(context(ITEM), held, ["--version"]).itemId).toBe(ITEM);
  });

  it("refuses no program, work not recorded, and a review of work not recorded", () => {
    const held = ledger(record(REVIEW, OTHER_ITEM));
    expect(() => installedItemOf(context(REVIEW), held, [])).toThrow(/after --/u);
    expect(() => installedItemOf(context(ITEM), held, ["status"])).toThrow(
      expect.objectContaining({ code: "work_installed_item_unknown" }),
    );
    expect(() => installedItemOf(context(REVIEW), held, ["status"])).toThrow(
      expect.objectContaining({ code: "work_installed_item_unknown" }),
    );
  });

  it("takes only an installed_app check of the worker's role, and says a role that did not read", async () => {
    const work = record(ITEM, null);
    const roles = (
      checks: readonly RoleEvaluationCheck[],
      roleId: string | null = "core-engineer",
    ) => ({
      roleOf: async () => roleId,
      checksOf: async () => checks,
    });
    const tests = { ...INSTALLED_CHECK, checkId: "core.tests", category: "tests" } as const;
    await expect(
      installedCheckOf(work, "core.installed-run", roles([tests, INSTALLED_CHECK])),
    ).resolves.toBe("core.installed-run");
    await expect(
      installedCheckOf(work, "core.tests", roles([tests, INSTALLED_CHECK])),
    ).rejects.toMatchObject({
      code: "work_installed_check_unknown",
      message: expect.stringContaining("it names core.installed-run"),
    });
    await expect(
      installedCheckOf(work, "core.installed-run", roles([tests])),
    ).rejects.toMatchObject({
      code: "work_installed_check_unknown",
      message: expect.stringContaining("names no installed_app check"),
    });
    await expect(
      installedCheckOf(work, "core.installed-run", roles([], null)),
    ).rejects.toMatchObject({
      code: "work_installed_check_unknown",
      message: expect.stringContaining("is no agent of this project"),
    });
    await expect(
      installedCheckOf(work, "core.installed-run", {
        roleOf: async () => "core-engineer",
        checksOf: async () => {
          throw new Error("role source hash mismatch");
        },
      }),
    ).rejects.toMatchObject({
      code: "work_installed_role_unreadable",
      message: expect.stringContaining("role source hash mismatch"),
    });
  });
});

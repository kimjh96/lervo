import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";
import { ROLE_CHECK_REASONS } from "@lervo/roles";
import type { RoleEvaluationCheck } from "@lervo/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkWorkArguments, parseWorkArguments } from "../src/work-command-arguments.js";
import type { Context } from "../src/work-command-moves.js";
import {
  judgeWorkRoleChecks,
  workRoleCheckPorts,
  type WorkRoleCheckPorts,
} from "../src/work-role-checks.js";
import { runCheckOf, runItemOf, type WorkRunAction } from "../src/work-run-subject.js";
import {
  runTestedWork,
  testedWorkPorts,
  type TestedWorkPorts,
} from "../src/work-tested-command.js";
import { TEST_RUN_REASONS } from "../src/work-tests-reader.js";
import {
  readTestRuns,
  recordTestRun,
  WORK_TEST_RUNS_DIRECTORY,
  type TestRun,
} from "../src/work-test-runs.js";

const ITEM = `pli_${"1".repeat(24)}`;
const OTHER_ITEM = `pli_${"2".repeat(24)}`;
const WORK_COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);

const directories: string[] = [];
async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-test-runs-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

const run = (overrides: Partial<TestRun> = {}): TestRun => ({
  at: "2026-12-20T06:00:00.000Z",
  itemId: ITEM,
  checkId: "core.tests",
  agentId: "agt_noel",
  commit: WORK_COMMIT,
  unchanged: true,
  command: ["pnpm", "exec", "vitest"],
  argumentsDigest: "d".repeat(64),
  exitCode: 0,
  signal: null,
  durationMs: 120,
  ...overrides,
});

describe("the test run store (ADR-0859)", () => {
  it("keeps each item's runs apart, owner-only, and counts a line that does not read", async () => {
    const root = await temporary();
    await recordTestRun(root, run());
    await recordTestRun(root, run({ exitCode: 1, at: "2026-12-20T06:05:00.000Z" }));
    await recordTestRun(root, run({ itemId: OTHER_ITEM }));
    const file = join(root, WORK_TEST_RUNS_DIRECTORY, `${ITEM}.jsonl`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const short = JSON.stringify(run({ commit: "aaaaaaaaaaaa" }));
    const noFlag = JSON.stringify({ ...run(), unchanged: undefined });
    await writeFile(file, `${await readFile(file, "utf8")}${short}\n${noFlag}\n{"broken"\n`);
    const read = await readTestRuns(root, ITEM);
    expect(read.runs.map((entry) => entry.exitCode)).toEqual([0, 1]);
    expect(read.skipped).toBe(3);
    await expect(readTestRuns(root, `pli_${"3".repeat(24)}`)).resolves.toEqual({
      runs: [],
      skipped: 0,
    });
  });
});

const TESTS_CHECK: RoleEvaluationCheck = {
  checkId: "core.tests",
  category: "tests",
  method: "deterministic",
  requirement: "The change's tests pass.",
  verificationSuiteId: null,
  evidenceRequired: true,
};

function ports(
  runs: readonly TestRun[],
  overrides: Partial<WorkRoleCheckPorts> = {},
): WorkRoleCheckPorts {
  return {
    roleOf: async () => "core-engineer",
    checksOf: async () => [TESTS_CHECK],
    installedRuns: async () => ({ runs: [], skipped: 0 }),
    holds: async () => true,
    testRuns: async () => ({ runs, skipped: 0 }),
    fullCommit: async (commit) => commit,
    ...overrides,
  };
}

const judgeAll = async (commit: string | null, checkPorts: WorkRoleCheckPorts) =>
  (await judgeWorkRoleChecks({ agentId: "agt_noel", itemId: ITEM, commit }, checkPorts)).checks;
const judge = async (commit: string | null, checkPorts: WorkRoleCheckPorts) =>
  (await judgeAll(commit, checkPorts))[0]!;

describe("the tests reader (ADR-0859)", () => {
  it("is unknown without a commit, without a recorded run, and with no run of the commit", async () => {
    expect(await judge(null, ports([run()]))).toMatchObject({
      status: "unknown",
      reason: TEST_RUN_REASONS.noCommit,
    });
    expect(await judge(WORK_COMMIT, ports([]))).toMatchObject({
      status: "unknown",
      reason: TEST_RUN_REASONS.unrecorded,
    });
    const other = await judge(WORK_COMMIT, ports([run({ commit: OTHER_COMMIT })]));
    expect(other).toMatchObject({
      status: "unknown",
      reason: TEST_RUN_REASONS.otherCommit,
      evidence: [],
    });
    expect(other.detail).toBe(
      "1 run(s), none of aaaaaaaaaaaa with the checkout unchanged; 1 of other commits",
    );
  });

  it("judges on the latest run of the work's commit, passed on exit 0 and failed otherwise", async () => {
    const passed = await judge(
      WORK_COMMIT,
      ports([run({ exitCode: 1 }), run({ at: "2026-12-20T06:10:00.000Z" })]),
    );
    expect(passed).toMatchObject({
      status: "passed",
      reason: TEST_RUN_REASONS.passed,
      evidence: [
        {
          ref: `test-run:${ITEM}@2026-12-20T06:10:00.000Z`,
          said: "pnpm exec vitest on aaaaaaaaaaaa exited 0",
        },
      ],
    });
    const failed = await judge(
      WORK_COMMIT,
      ports([
        run(),
        run({ at: "2026-12-20T06:10:00.000Z", exitCode: null, signal: "SIGTERM" }),
        run({ at: "2026-12-20T06:20:00.000Z", commit: OTHER_COMMIT }),
      ]),
    );
    expect(failed).toMatchObject({
      status: "failed",
      reason: TEST_RUN_REASONS.failed,
      evidence: [{ said: "pnpm exec vitest on aaaaaaaaaaaa ended by SIGTERM" }],
    });
  });

  it("never judges on a run whose checkout changed while it ran, and counts it", async () => {
    const changedOnly = await judge(WORK_COMMIT, ports([run({ unchanged: false })]));
    expect(changedOnly).toMatchObject({ status: "unknown", reason: TEST_RUN_REASONS.otherCommit });
    expect(changedOnly.detail).toContain("1 run(s) of it with the checkout changed");
    const decided = await judge(
      WORK_COMMIT,
      ports([run({ exitCode: 1 }), run({ at: "2026-12-20T06:10:00.000Z", unchanged: false })]),
    );
    expect(decided).toMatchObject({
      status: "failed",
      detail: "1 run(s) of it with the checkout changed",
    });
  });

  it("judges each check on the runs recorded for it, and says unread lines", async () => {
    const other = { ...TESTS_CHECK, checkId: "core.contract-tests" };
    const checks = await judgeAll(
      WORK_COMMIT,
      ports([run(), run({ checkId: "core.contract-tests", exitCode: 2 })], {
        checksOf: async () => [TESTS_CHECK, other],
        testRuns: async () => ({
          runs: [run(), run({ checkId: "core.contract-tests", exitCode: 2 })],
          skipped: 1,
        }),
      }),
    );
    expect(checks.map(({ checkId, status, detail }) => [checkId, status, detail])).toEqual([
      [
        "core.tests",
        "passed",
        "1 run(s) recorded for other checks; 1 recorded line(s) did not read",
      ],
      [
        "core.contract-tests",
        "failed",
        "1 run(s) recorded for other checks; 1 recorded line(s) did not read",
      ],
    ]);
  });

  it("reads the work's runs and its full commit once for all its checks", async () => {
    const testRuns = vi.fn(async () => ({ runs: [run()], skipped: 0 }));
    const fullCommit = vi.fn(async () => WORK_COMMIT);
    const second = { ...TESTS_CHECK, checkId: "core.more-tests" };
    await judgeAll(
      "aaaaaaa",
      ports([], { checksOf: async () => [TESTS_CHECK, second], testRuns, fullCommit }),
    );
    expect(testRuns).toHaveBeenCalledTimes(1);
    expect(fullCommit).toHaveBeenCalledTimes(1);
    expect(fullCommit).toHaveBeenCalledWith("aaaaaaa");
  });

  it("judges an abbreviated work commit by the full commit it names", async () => {
    const reading = await judge("aaaaaaa", ports([run()], { fullCommit: async () => WORK_COMMIT }));
    expect(reading.status).toBe("passed");
  });

  it("is unreadable when Git cannot name the work's commit, and never asks a forge", async () => {
    const reading = await judge(
      WORK_COMMIT,
      ports([run()], {
        fullCommit: async () => {
          throw new Error("unknown revision");
        },
      }),
    );
    expect(reading).toMatchObject({
      status: "unknown",
      reason: ROLE_CHECK_REASONS.unreadable,
      detail: "unknown revision",
    });
  });
});

function git(root: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { encoding: "utf8" },
  ).trim();
}

async function repository(): Promise<string> {
  const root = await temporary();
  git(root, "init", "-q");
  await writeFile(join(root, "tracked.txt"), "one\n");
  git(root, "add", "tracked.txt");
  git(root, "commit", "-q", "-m", "a");
  return root;
}

describe("the checkout a test run reads, by Git (ADR-0859)", () => {
  it("names HEAD's full commit, each tracked change, staged or not, and each untracked file Git does not ignore", async () => {
    const root = await repository();
    await writeFile(join(root, ".gitignore"), "build/\n");
    git(root, "add", ".gitignore");
    git(root, "commit", "-q", "-m", "ignore");
    const head = git(root, "rev-parse", "HEAD");
    const { checkout } = testedWorkPorts(root, process.env);
    await expect(checkout()).resolves.toEqual({ commit: head, changed: [] });
    await mkdir(join(root, "build"));
    await writeFile(join(root, "build", "out.js"), "ignored\n");
    await expect(checkout()).resolves.toEqual({ commit: head, changed: [] });
    await mkdir(join(root, "lib"));
    await writeFile(join(root, "lib", "helper.mjs"), "new\n");
    await expect(checkout()).resolves.toEqual({ commit: head, changed: ["lib/helper.mjs"] });
    await writeFile(join(root, "tracked.txt"), "two\n");
    await expect(checkout()).resolves.toEqual({
      commit: head,
      changed: ["tracked.txt", "lib/helper.mjs"],
    });
    git(root, "add", "tracked.txt");
    await expect(checkout()).resolves.toEqual({
      commit: head,
      changed: ["tracked.txt", "lib/helper.mjs"],
    });
  });

  it("reads the whole worktree, with paths from its top, when the run starts in a subdirectory", async () => {
    const root = await repository();
    await mkdir(join(root, "pkg"));
    await writeFile(join(root, "pkg", "check.mjs"), 'await import("../helper.mjs");\n');
    git(root, "add", "pkg/check.mjs");
    git(root, "commit", "-q", "-m", "check");
    const head = git(root, "rev-parse", "HEAD");
    // A configuration that makes `git diff` relative to the subdirectory leaves the top's changes
    // out unless the read says otherwise (Bora on #1926).
    git(root, "config", "diff.relative", "true");
    const { checkout } = testedWorkPorts(join(root, "pkg"), process.env);
    await expect(checkout()).resolves.toEqual({ commit: head, changed: [] });
    await writeFile(join(root, "helper.mjs"), "export {};\n");
    await writeFile(join(root, "pkg", "local.mjs"), "export {};\n");
    await writeFile(join(root, "tracked.txt"), "two\n");
    await expect(checkout()).resolves.toEqual({
      commit: head,
      changed: ["tracked.txt", "helper.mjs", "pkg/local.mjs"],
    });
  });

  it("names the full commit of an abbreviation, and throws for one Git does not know", async () => {
    const root = await repository();
    const head = git(root, "rev-parse", "HEAD");
    const { fullCommit } = workRoleCheckPorts(root);
    await expect(fullCommit(head.slice(0, 10))).resolves.toBe(head);
    await expect(fullCommit("e".repeat(40))).rejects.toThrow();
  });
});

describe("lervo work tested (ADR-0859)", () => {
  function workPorts(overrides: Partial<TestedWorkPorts> = {}) {
    const recorded: TestRun[] = [];
    const times = [new Date("2026-12-20T06:00:00.000Z"), new Date("2026-12-20T06:00:01.500Z")];
    const value: TestedWorkPorts = {
      checkout: vi.fn(async () => ({ commit: WORK_COMMIT, changed: [] })),
      run: vi.fn(async () => ({ exitCode: 0, signal: null })),
      record: async (_root, entry) => void recorded.push(entry),
      now: () => times.shift() ?? new Date("2026-12-20T06:00:02.000Z"),
      ...overrides,
    };
    return { value, recorded };
  }
  const input = (program: string[]) => ({
    root: "/r",
    agentId: "agt_noel",
    itemId: ITEM,
    checkId: "core.tests",
    program,
  });

  it("records the run with its commit, command words, and how it ended", async () => {
    const { value, recorded } = workPorts();
    const program = ["pnpm", "exec", "vitest", "run", "private/path.test.ts"];
    const { run: kept, text } = await runTestedWork(input(program), value);
    expect(value.run).toHaveBeenCalledWith(program);
    expect(recorded).toEqual([kept]);
    expect(kept).toMatchObject({
      at: "2026-12-20T06:00:00.000Z",
      commit: WORK_COMMIT,
      unchanged: true,
      checkId: "core.tests",
      command: ["pnpm", "exec", "vitest"],
      exitCode: 0,
      durationMs: 1500,
    });
    expect(JSON.stringify(kept)).not.toContain("private/path");
    expect(text).toBe(
      `Recorded for core.tests of ${ITEM}: pnpm exec vitest on aaaaaaaaaaaa exited 0 (test-run:${ITEM}@2026-12-20T06:00:00.000Z).\n`,
    );
  });

  it("runs nothing on a checkout whose tracked files differ from HEAD", async () => {
    const changed = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts"];
    const { value, recorded } = workPorts({
      checkout: async () => ({ commit: WORK_COMMIT, changed }),
    });
    await expect(runTestedWork(input(["pnpm", "test"]), value)).rejects.toMatchObject({
      code: "work_tested_uncommitted",
      message: expect.stringContaining("7 file(s) differ from aaaaaaaaaaaa or are untracked"),
    });
    await expect(runTestedWork(input(["pnpm", "test"]), value)).rejects.toMatchObject({
      message: expect.stringContaining("e.ts, and 2 more"),
    });
    expect(value.run).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it("records a run whose checkout changed while it ran as evidence for no commit", async () => {
    const after = [
      { commit: WORK_COMMIT, changed: [] },
      { commit: OTHER_COMMIT, changed: [] },
    ];
    const { value, recorded } = workPorts({ checkout: async () => after.shift()! });
    const { text } = await runTestedWork(input(["pnpm", "test"]), value);
    expect(recorded[0]).toMatchObject({ commit: WORK_COMMIT, unchanged: false });
    expect(text).toContain("The checkout changed during the run");
    const edited = [
      { commit: WORK_COMMIT, changed: [] },
      { commit: WORK_COMMIT, changed: ["a.ts"] },
    ];
    const second = workPorts({ checkout: async () => edited.shift()! });
    await runTestedWork(input(["pnpm", "test"]), second.value);
    expect(second.recorded[0]?.unchanged).toBe(false);
  });

  it("records a run whose checkout could not be read afterwards as evidence for no commit", async () => {
    let reads = 0;
    const { value, recorded } = workPorts({
      checkout: async () => {
        reads += 1;
        if (reads > 1) throw new Error("index locked");
        return { commit: WORK_COMMIT, changed: [] };
      },
    });
    const { text } = await runTestedWork(input(["pnpm", "test"]), value);
    expect(recorded[0]?.unchanged).toBe(false);
    expect(text).toContain("could not be read after the run (index locked)");
  });

  it("says a checkout it could not read, a program that did not start, and a run not recorded", async () => {
    const unread = workPorts({
      checkout: async () => {
        throw new Error("not a git repository");
      },
    });
    await expect(runTestedWork(input(["pnpm", "test"]), unread.value)).rejects.toMatchObject({
      code: "work_tested_checkout_unreadable",
    });
    expect(unread.value.run).not.toHaveBeenCalled();
    const unstarted = workPorts({
      run: async () => {
        throw new Error("spawn nope ENOENT");
      },
    });
    await expect(runTestedWork(input(["nope"]), unstarted.value)).rejects.toMatchObject({
      code: "work_tested_unstarted",
      message: expect.stringContaining("nope did not start"),
    });
    expect(unstarted.recorded).toEqual([]);
    const unrecorded = workPorts({
      record: async () => {
        throw new Error("disk full");
      },
    });
    await expect(runTestedWork(input(["pnpm", "test"]), unrecorded.value)).rejects.toMatchObject({
      code: "work_tested_unrecorded",
      message: expect.stringContaining("disk full"),
    });
  });

  it("runs the program in the checkout and records the real run", async () => {
    const root = await repository();
    const ports = testedWorkPorts(root, process.env);
    const program = [process.execPath, "-e", "process.exit(3)"];
    const { run: kept } = await runTestedWork({ ...input(program), root }, ports);
    expect(kept).toMatchObject({
      commit: git(root, "rev-parse", "HEAD"),
      unchanged: true,
      exitCode: 3,
    });
    expect((await readTestRuns(root, ITEM)).runs).toEqual([kept]);
  });

  it("runs nothing beside an untracked file a committed check could load (Bora on #1926)", async () => {
    const root = await repository();
    await writeFile(join(root, "check.mjs"), 'await import("./helper.mjs");\n');
    git(root, "add", "check.mjs");
    git(root, "commit", "-q", "-m", "check");
    await writeFile(join(root, "helper.mjs"), "export {};\n");
    const ports = testedWorkPorts(root, process.env);
    const program = [process.execPath, "check.mjs"];
    await expect(runTestedWork({ ...input(program), root }, ports)).rejects.toMatchObject({
      code: "work_tested_uncommitted",
      message: expect.stringContaining("helper.mjs"),
    });
    expect((await readTestRuns(root, ITEM)).runs).toEqual([]);
  });

  it("runs nothing from a subdirectory beside an untracked file outside it", async () => {
    const root = await repository();
    await mkdir(join(root, "pkg"));
    await writeFile(join(root, "pkg", "check.mjs"), 'await import("../helper.mjs");\n');
    git(root, "add", "pkg/check.mjs");
    git(root, "commit", "-q", "-m", "check");
    await writeFile(join(root, "helper.mjs"), "export {};\n");
    const ports = testedWorkPorts(join(root, "pkg"), process.env);
    const program = [process.execPath, "check.mjs"];
    await expect(runTestedWork({ ...input(program), root }, ports)).rejects.toMatchObject({
      code: "work_tested_uncommitted",
      message: expect.stringContaining("helper.mjs"),
    });
    expect((await readTestRuns(root, ITEM)).runs).toEqual([]);
  });

  it("takes --check, no --json, and no option of another action", () => {
    const check = (args: string[]) => {
      const { values, positionals } = parseWorkArguments(args);
      checkWorkArguments(positionals[0], positionals, values);
    };
    expect(() => check(["tested", ITEM, "--check", "a", "--json"])).toThrow(/no --json/u);
    expect(() => check(["tested", "--commit", WORK_COMMIT])).toThrow(/no --commit/u);
    expect(() => check(["tested", ITEM])).toThrow(/takes --check/u);
    expect(() => check(["tested", ITEM, "--check", "core.tests"])).not.toThrow();
  });
});

describe("the work a test run is recorded for (ADR-0859)", () => {
  const TESTED: WorkRunAction = { action: "tested", category: "tests", program: "the program" };
  const REVIEW = `pli_${"4".repeat(24)}`;
  const record = (itemId: string, reviews: string | null) =>
    ({ itemId, reviews, worker: { kind: "agent", agentId: "agt_noel" } }) as unknown as WorkRecord;
  const ledger = (...records: WorkRecord[]) =>
    ({ records: new Map(records.map((entry) => [entry.itemId, entry])) }) as unknown as WorkLedger;
  const context = (item: string) => ({ item }) as unknown as Context;

  it("records a reviewer's run for the work the review reviews, and refuses work not recorded", () => {
    const held = ledger(record(ITEM, null), record(REVIEW, ITEM));
    expect(runItemOf(TESTED, context(REVIEW), held, ["pnpm"]).itemId).toBe(ITEM);
    expect(() => runItemOf(TESTED, context(REVIEW), held, [])).toThrow(
      "tested takes the program to run after --.",
    );
    expect(() => runItemOf(TESTED, context(OTHER_ITEM), held, ["pnpm"])).toThrow(
      expect.objectContaining({ code: "work_tested_item_unknown" }),
    );
  });

  it("takes only a tests check of the worker's role", async () => {
    const work = record(ITEM, null);
    const installed: RoleEvaluationCheck = {
      ...TESTS_CHECK,
      checkId: "core.installed-run",
      category: "installed_app",
    };
    const roles = {
      roleOf: async () => "core-engineer",
      checksOf: async () => [TESTS_CHECK, installed],
    } as const;
    await expect(runCheckOf(TESTED, work, "core.tests", roles)).resolves.toBe("core.tests");
    await expect(runCheckOf(TESTED, work, "core.installed-run", roles)).rejects.toMatchObject({
      code: "work_tested_check_unknown",
      message: expect.stringContaining(
        "names no tests check core.installed-run; it names core.tests",
      ),
    });
    await expect(
      runCheckOf(TESTED, work, "core.tests", {
        roleOf: async () => {
          throw new Error("agents unreadable");
        },
        checksOf: async () => [],
      }),
    ).rejects.toMatchObject({ code: "work_tested_role_unreadable" });
  });
});

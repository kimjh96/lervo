import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CheckForgeError } from "../src/check-forge-error.js";
import type { OwnerRuleCiForge, OwnerRuleCiRun } from "../src/owner-rule-ci-forge.js";
import {
  CI_READING_GIVES_UP,
  ownerRuleCiReadingDueAt,
  runOwnerRuleCiReading,
} from "../src/owner-rule-ci-reading.js";
import {
  OWNER_RULE_CI_RUNS_DIRECTORY,
  readCiReadingState,
  readStoredCiRuns,
  storeCiRun,
  writeCiReadingState,
} from "../src/owner-rule-ci-runs.js";
import { ownerRuleDayReportPath, type ReportedRule } from "../src/owner-rule-day-report.js";

const DAY = "2026-12-06";
const BEFORE = "2026-12-05";
const COMMITS = ".github/workflows/commit-convention.yml";
const QUALITY = ".github/workflows/quality.yml";
const NOON = Date.parse("2026-12-07T12:00:00.000Z");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-ci-reading-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const rule = (ruleId: string, check: string): ReportedRule =>
  ({
    ruleId,
    title: ruleId,
    status: "active",
    enforcement: {
      basedOn: `sha256:${"a".repeat(64)}`,
      points: [{ point: "ci", check }],
      none: null,
      noMechanism: [],
      by: "owner",
      evidenceRefs: [],
      decidedAt: "2026-12-06T00:00:00.000Z",
    },
  }) as unknown as ReportedRule;

const ciChecks = async () => [
  { check: `${COMMITS}#commitlint`, name: "commitlint" },
  { check: `${QUALITY}#lint`, name: "lint" },
];

/** A forge that lists `runs` by workflow file and day, and gives each run one finished job. */
function forge(runs: Record<string, OwnerRuleCiRun[]>, fail?: (call: string) => void) {
  const calls: string[] = [];
  const called = (call: string) => {
    calls.push(call);
    fail?.(call);
  };
  const port: OwnerRuleCiForge = {
    runs: async (file, day) => {
      called(`runs ${file} ${day}`);
      return runs[`${file} ${day}`] ?? [];
    },
    jobs: async (runId) => {
      called(`jobs ${runId}`);
      return [
        {
          id: runId * 10,
          name: "commitlint",
          conclusion: "success",
          completedAt: `${DAY}T10:00:00Z`,
        },
        {
          id: runId * 10 + 1,
          name: "commitlint",
          conclusion: "skipped",
          completedAt: `${DAY}T10:00:00Z`,
        },
      ];
    },
  };
  return { port, calls };
}

const run = (id: number, extra: Partial<OwnerRuleCiRun> = {}): OwnerRuleCiRun => ({
  id,
  attempt: 1,
  completed: true,
  ...extra,
});

const read = (
  port: OwnerRuleCiForge,
  extra: Partial<Parameters<typeof runOwnerRuleCiReading>[0]> = {},
) =>
  runOwnerRuleCiReading({
    root,
    now: () => NOON,
    stopped: () => false,
    rules: async () => ({ rules: [rule("rule_titles", `${COMMITS}#commitlint`)], unreadable: [] }),
    ciChecks,
    forge: port,
    ...extra,
  });

const unanswered = () => {
  throw new CheckForgeError("forge_unanswered");
};

describe("the reading of a day's CI runs outside the cycle (ADR-0959)", () => {
  it("stores every run of the named workflows and settles the day", async () => {
    await storeCiRun(root, "2026-12-01", {
      workflow: COMMITS,
      runId: 1,
      attempt: 1,
      completed: true,
      jobs: [],
    });
    const github = forge({
      [`commit-convention.yml ${BEFORE}`]: [run(11)],
      [`commit-convention.yml ${DAY}`]: [run(12), run(13)],
    });
    expect(await read(github.port)).toEqual({ status: "settled", asked: 5, stored: 3 });
    expect(github.calls).toEqual([
      `runs commit-convention.yml ${BEFORE}`,
      "jobs 11",
      `runs commit-convention.yml ${DAY}`,
      "jobs 12",
      "jobs 13",
    ]);
    expect(readCiReadingState(root)).toEqual({
      settled: { day: DAY, status: "read", workflows: [COMMITS], runs: 3 },
      failing: null,
    });
    // Only a job that ended in success or failure is kept, and only the two days a report reads.
    expect((await readStoredCiRuns(root, DAY)).get(12)?.jobs.map((job) => job.id)).toEqual([120]);
    expect((await readdir(resolve(root, OWNER_RULE_CI_RUNS_DIRECTORY))).sort()).toEqual([
      `${BEFORE}.jsonl`,
      `${DAY}.jsonl`,
      "state.json",
    ]);
    // The day is read: the next reading waits for the next day and asks nothing.
    github.calls.length = 0;
    expect(await read(github.port)).toEqual({
      status: "not_due",
      at: Date.parse("2026-12-08T00:10:00.000Z"),
    });
    expect(github.calls).toEqual([]);
  });

  it("asks only for runs not stored, not ended, or run again since", async () => {
    const github = forge({
      [`commit-convention.yml ${BEFORE}`]: [run(11), run(12, { completed: false }), run(13)],
    });
    await read(github.port);
    // The next day's report reads that creation day again.
    github.calls.length = 0;
    const next = forge({
      [`commit-convention.yml ${BEFORE}`]: [run(11), run(12), run(13, { attempt: 2 }), run(14)],
    });
    await writeCiReadingState(root, { settled: null, failing: null });
    expect(await read(next.port)).toMatchObject({ status: "settled", stored: 3 });
    expect(next.calls.filter((call) => call.startsWith("jobs"))).toEqual([
      "jobs 12",
      "jobs 13",
      "jobs 14",
    ]);
    expect((await readStoredCiRuns(root, BEFORE)).get(13)?.attempt).toBe(2);
  });

  it("keeps what a failed reading stored, names the failure, and goes on from there", async () => {
    const runs = { [`commit-convention.yml ${DAY}`]: [run(11), run(12), run(13)] };
    const cut = forge(runs, (call) => {
      if (call === "jobs 13") unanswered();
    });
    expect(await read(cut.port)).toEqual({
      status: "failed",
      code: "forge_unanswered",
      failures: 1,
      by: Date.parse("2026-12-07T23:00:00.000Z"),
    });
    expect(readCiReadingState(root)).toEqual({
      settled: null,
      failing: {
        day: DAY,
        since: new Date(NOON).toISOString(),
        failures: 1,
        code: "forge_unanswered",
      },
    });
    const whole = forge(runs);
    expect(await read(whole.port)).toMatchObject({ status: "settled", stored: 1 });
    expect(whole.calls.filter((call) => call.startsWith("jobs"))).toEqual(["jobs 13"]);
  });

  it("gives up with the code only after both the time and the tries, and new runs start it over", async () => {
    const { milliseconds, failures } = CI_READING_GIVES_UP;
    const failing = (count: number, since: number) =>
      writeCiReadingState(root, {
        settled: null,
        failing: {
          day: DAY,
          since: new Date(since).toISOString(),
          failures: count,
          code: "forge_unanswered",
        },
      });
    const dead = forge({}, unanswered);
    await failing(failures - 2, NOON - milliseconds);
    expect(await read(dead.port)).toMatchObject({ status: "failed" });
    await failing(failures, NOON - milliseconds + 1);
    expect(await read(dead.port)).toMatchObject({ status: "failed" });

    await failing(failures, NOON - milliseconds);
    const moving = forge({ [`commit-convention.yml ${DAY}`]: [run(11), run(12)] }, (call) => {
      if (call === "jobs 12") unanswered();
    });
    expect(await read(moving.port)).toMatchObject({ status: "failed", failures: 1 });

    await failing(failures - 1, NOON - milliseconds);
    expect(await read(dead.port)).toMatchObject({ status: "settled", stored: 0 });
    expect(readCiReadingState(root)).toEqual({
      settled: { day: DAY, status: "unread", workflows: [COMMITS], code: "forge_unanswered" },
      failing: null,
    });
    expect(await read(dead.port)).toMatchObject({ status: "not_due" });
  });

  it("gives up as usual while a run never ends, and stores that run once", async () => {
    const stuck = () =>
      forge(
        { [`commit-convention.yml ${DAY}`]: [run(11, { completed: false }), run(12)] },
        (call) => {
          if (call === "jobs 12") unanswered();
        },
      ).port;
    const { milliseconds, failures } = CI_READING_GIVES_UP;
    const at = (tries: number) => NOON + ((tries - 1) * milliseconds) / (failures - 1);
    for (let tries = 1; tries < failures; tries += 1)
      expect(await read(stuck(), { now: () => at(tries) })).toMatchObject({
        status: "failed",
        failures: tries,
      });
    expect(await read(stuck(), { now: () => at(failures) })).toMatchObject({
      status: "settled",
      stored: 0,
    });
    expect(readCiReadingState(root).settled).toMatchObject({
      status: "unread",
      code: "forge_unanswered",
    });
    const file = resolve(root, OWNER_RULE_CI_RUNS_DIRECTORY, `${DAY}.jsonl`);
    expect((await readFile(file, "utf8")).split("\n").filter(Boolean)).toHaveLength(1);
  });

  it.each([
    ["has ended", { completed: true }],
    ["was run again", { completed: false, attempt: 2 }],
  ])("starts the wait over when a run read before %s", async (_since, change) => {
    const day = (first: OwnerRuleCiRun) =>
      forge({ [`commit-convention.yml ${DAY}`]: [first, run(12)] }, (call) => {
        if (call === "jobs 12") unanswered();
      }).port;
    const open = run(11, { completed: false });
    await read(day(open));
    expect(await read(day(open))).toMatchObject({ failures: 2 });
    expect(await read(day({ ...open, ...change }))).toMatchObject({ failures: 1 });
  });

  it("keeps the wait going when a run only finished more jobs and has not ended", async () => {
    const { port } = forge(
      { [`commit-convention.yml ${DAY}`]: [run(11, { completed: false }), run(12)] },
      (call) => {
        if (call === "jobs 12") unanswered();
      },
    );
    let finished = 0;
    const growing: OwnerRuleCiForge = {
      ...port,
      jobs: async (runId) => {
        const [job] = await port.jobs(runId);
        finished += 1;
        return Array.from({ length: finished }, (_, id) => ({ ...job!, id }));
      },
    };
    expect(await read(growing)).toMatchObject({ failures: 1 });
    expect(await read(growing)).toMatchObject({ failures: 2 });
    const kept = await readStoredCiRuns(root, DAY);
    expect([...kept.values()].map((each) => each.jobs.length)).toEqual([2]);
  });

  it("gives up at the first failure once the report waits no longer, with that failure's code", async () => {
    const end = Date.parse("2026-12-07T23:00:00.000Z");
    const dead = forge({}, unanswered);
    expect(await read(dead.port, { now: () => end - 1 })).toMatchObject({
      status: "failed",
      failures: 1,
      by: end,
    });
    expect(await read(dead.port, { now: () => end })).toMatchObject({ status: "settled" });
    expect(readCiReadingState(root).settled).toMatchObject({
      status: "unread",
      code: "forge_unanswered",
    });
  });

  it("stops between two answers when the resident stops, and settles nothing", async () => {
    let stopped = false;
    const github = forge({ [`commit-convention.yml ${DAY}`]: [run(11), run(12)] }, (call) => {
      if (call === "jobs 11") stopped = true;
    });
    expect(await read(github.port, { stopped: () => stopped })).toEqual({ status: "stopped" });
    expect(github.calls).not.toContain("jobs 12");
    expect([...(await readStoredCiRuns(root, DAY)).keys()]).toEqual([11]);
    expect(readCiReadingState(root).settled).toBeNull();
  });

  it("reads the day again for a workflow a rule named since", async () => {
    // Two days without a run store none, and that is a day read, not a failure.
    expect(await read(forge({}).port)).toEqual({ status: "settled", asked: 2, stored: 0 });
    const github = forge({});
    const rules = async () => ({
      rules: [rule("rule_titles", `${COMMITS}#commitlint`), rule("rule_lint", `${QUALITY}#lint`)],
      unreadable: [],
    });
    expect(await read(github.port, { rules })).toMatchObject({ status: "settled" });
    expect(readCiReadingState(root).settled?.workflows).toEqual([COMMITS, QUALITY]);
  });

  it("asks GitHub nothing when no rule's job is run here, and names what it could not read", async () => {
    const github = forge({});
    const none = { status: "not_due", at: Date.parse("2026-12-08T00:10:00.000Z") };
    expect(await read(github.port, { rules: async () => ({ rules: [], unreadable: [] }) })).toEqual(
      none,
    );
    expect(await read(github.port, { ciChecks: async () => [] })).toEqual(none);
    const broken = async () => {
      throw new Error("unreadable");
    };
    // The report's own step says that the rules do not read; the reading adds no failure to it.
    expect(await read(github.port, { rules: broken })).toEqual(none);
    expect(readCiReadingState(root).failing).toBeNull();
    expect(await read(github.port, { ciChecks: broken })).toMatchObject({
      status: "failed",
      code: "ci_workflows_unreadable",
    });
    await mkdir(resolve(root, OWNER_RULE_CI_RUNS_DIRECTORY, `${BEFORE}.jsonl`), {
      recursive: true,
    });
    expect(await read(github.port)).toMatchObject({ status: "failed", code: "ci_runs_unkept" });
    expect(github.calls).toEqual([]);
  });

  it("is due once the day's last actions can have ended, until the report is written", async () => {
    const opens = Date.parse("2026-12-07T00:10:00.000Z");
    expect(await ownerRuleCiReadingDueAt(root, opens - 1)).toBe(opens);
    expect(await ownerRuleCiReadingDueAt(root, opens)).toBe(opens);
    const report = ownerRuleDayReportPath(root, DAY);
    await mkdir(dirname(report), { recursive: true });
    await writeFile(report, "{}");
    expect(await ownerRuleCiReadingDueAt(root, NOON)).toBe(opens + 86_400_000);
  });
});

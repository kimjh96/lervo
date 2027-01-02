import { expect, it } from "vitest";

import { shadowReport } from "../lib/ci-proof-shadow-report.mjs";
import { findFailures, judgeFailures } from "../lib/ci-proof-shadow-sweep.mjs";
import { treesToTry } from "../lib/ci-proof-tries.mjs";
import { countFailures, markFailure, settleFailure } from "../lib/ci-proof-verdict.mjs";

const NO_BUILDERS = { files: new Set(), packages: [] };

const own = [{ test: "a", error: "expected <n>" }];
const fails = { result: "failed", failures: own };
const failsOtherwise = { result: "failed", failures: [{ test: "a", error: "timed out" }] };
const passes = { result: "passed", failures: [] };
const settle = (over) =>
  settleFailure({
    failures: own,
    failed: [fails, fails, fails],
    passed: [[passes, passes, passes]],
    repair: null,
    waits: false,
    ...over,
  });

it("calls a failure repaired only when it repeats and a later change passes", () => {
  expect(settle({ repair: { run: 9 } })).toEqual({ verdict: "repaired" });
  expect(settle({ waits: true })).toEqual({ verdict: "waiting" });
  expect(settle({})).toEqual({ verdict: "unknown", reason: "no_repair_seen" });
  expect(settle({ failed: [fails, fails], repair: { run: 9 } })).toEqual({
    verdict: "unknown",
    reason: "tree_not_tried",
  });
});

it("calls a failure unsteady only when it also fails where it had passed", () => {
  const failed = [fails, passes, fails];
  expect(settle({ failed, passed: [[passes, fails, passes]] })).toEqual({ verdict: "unsteady" });
  // One pass in three can be a new defect that fails half the time.
  expect(settle({ failed, repair: { run: 9 } })).toEqual({ verdict: "undecided" });
  expect(settle({ failed, passed: [[failsOtherwise, passes, passes]] })).toEqual({
    verdict: "undecided",
  });
});

const ended = (reason) => ({ run: 1, endedBy: [{ reason, detail: "x" }] });
const holds = { run: 2, endedBy: [] };
const unseen = { run: 3, unknown: "does_not_pass_there" };

it.each([
  ["every pass is ended", [ended("late_import_changed"), ended("input_changed")], { mark: "runs" }],
  ["one pass holds", [ended("late_import_changed"), unseen, holds], { mark: "skipped", by: 2 }],
  [
    "one pass is unknown",
    [ended("late_import_changed"), unseen],
    { mark: "unknown", reason: "does_not_pass_there" },
  ],
  ["there is no pass", [], { mark: "unknown", reason: "no_pass_found" }],
])("marks a failure when %s", (_name, given, mark) => {
  expect(markFailure({ passes: given })).toEqual(mark);
});

const entry = (id, verdict, given, over = {}) => ({
  id,
  run: 7,
  file: "a.test.ts",
  at: "2027-01-02T00:00:00Z",
  failures: own,
  verdict,
  passes: given,
  mark: markFailure({ passes: given }),
  ...over,
});

it("counts repaired failures by mark, and those whose test was edited apart", () => {
  const edited = ended("test_file_changed");
  const entries = [
    entry("1", "repaired", [ended("late_import_changed")]),
    // Edited since one pass only: the other pass still needed the record.
    entry("2", "repaired", [edited, ended("late_import_changed")]),
    entry("3", "repaired", [edited]),
    entry("4", "repaired", [holds]),
    entry("5", "repaired", [unseen]),
    entry("6", "unsteady", [holds]),
    entry("7", "undecided", [holds]),
    entry("8", "waiting", [holds]),
    entry("9", "unknown", [holds], { reason: "no_repair_seen" }),
    entry("10", "waiting", [ended("late_import_changed")]),
  ];
  expect(countFailures(entries)).toEqual({
    failures: 10,
    verdicts: { repaired: 5, unsteady: 1, undecided: 1, waiting: 2, unknown: 1 },
    repaired: {
      marked: 2,
      missed: ["4"],
      unknown: { does_not_pass_there: 1 },
      testEdited: 1,
    },
    skippedUnsettled: [
      { id: "8", why: "waiting" },
      { id: "9", why: "no_repair_seen" },
    ],
    unsteady: { skipped: 1 },
    unknownVerdicts: { no_repair_seen: 1 },
  });
});

it("names a failure that would have been skipped before and after the wait for its repair", () => {
  const now = Date.parse("2027-01-10T00:00:00Z");
  const reportAt = (at) => {
    const failure = {
      ...entry("1.1:a", undefined, [{ ...holds, outcomes: [passes, passes, passes] }], { at }),
      failed: [fails, fails, fails],
    };
    const state = { failures: [failure], wholeRuns: [] };
    judgeFailures({
      state,
      tries: new Map(),
      settled: {},
      root: "",
      entries: new Map(),
      builders: NO_BUILDERS,
      now,
    });
    return shadowReport({ state, countFrom: null, repository: "o/r", now, notes: [] }).markdown;
  };
  expect(reportAt("2027-01-09T00:00:00Z")).toContain("- `1.1:a`: waiting");
  const late = reportAt("2027-01-05T00:00:00Z");
  expect(late).toContain("- `1.1:a`: no_repair_seen");
  expect(late).toContain("would have been skipped: **1**");
});

it("reports an undecided failure without its mark, and counts from the date it is told", () => {
  const entries = [
    entry("old", "repaired", [holds], { at: "2026-12-30T00:00:00Z" }),
    entry("new", "undecided", [holds]),
  ];
  const { summary, markdown } = shadowReport({
    state: { failures: entries, wholeRuns: [] },
    countFrom: "2027-01-01T00:00:00Z",
    repository: "o/r",
    now: Date.parse("2027-01-04T12:00:00Z"),
    notes: [],
  });
  expect(summary).toMatchObject({ days: 2.5, failures: 1, repaired: { missed: [] } });
  expect(summary.skippedUnsettled).toEqual([]);
  // The days are told, and are no condition of the step.
  expect(markdown).toContain("2.5 days so far.");
  expect(markdown).toContain("- `new` ([run](https://github.com/o/r/actions/runs/7)): a");
  expect(markdown.split("`new`")).toHaveLength(2);
  expect(JSON.stringify(summary)).not.toContain('"skipped"');
});

const waiting = (id, trees, over = {}) => ({
  id,
  file: `${id}.test.ts`,
  tree: `${id}-failed`,
  revision: "r",
  parents: [],
  passes: trees.map((tree) => ({ tree, revision: "r", parents: [] })),
  ...over,
});

it("asks for whole failures, joins what shares a tree, and stops at its limit", () => {
  const { asked, trees } = treesToTry([
    waiting("a", ["main"]),
    waiting("b", ["main"]),
    waiting("done", ["main"], { failed: [] }),
    waiting("gone", [], { unknown: "tree_gone" }),
    waiting("given-up", ["main"], { asked: 2 }),
    waiting(
      "many",
      Array.from({ length: 14 }, (_, index) => `tree-${index}`),
    ),
  ]);
  expect(asked).toEqual(["a", "b"]);
  expect(trees.map(({ tree, files }) => [tree, files])).toEqual([
    ["a-failed", ["a.test.ts"]],
    ["main", ["a.test.ts", "b.test.ts"]],
    ["b-failed", ["b.test.ts"]],
  ]);
});

it("keeps an answer a person settled over its own", () => {
  const now = Date.parse("2027-01-02T01:00:00Z");
  const state = {
    failures: [
      {
        ...entry("1", undefined, [{ ...holds, outcomes: [passes] }]),
        failed: [fails, passes, fails],
      },
    ],
  };
  const judge = (settled) => {
    judgeFailures({
      state,
      tries: new Map(),
      settled,
      root: "",
      entries: new Map(),
      builders: NO_BUILDERS,
      now,
    });
    return state.failures[0];
  };
  expect(judge({})).toMatchObject({ verdict: "undecided", mark: { mark: "skipped" } });
  expect(judge({ 1: { verdict: "repaired", why: "the repair names the cause" } })).toMatchObject({
    verdict: "repaired",
    reason: "the repair names the cause",
  });
});

it("asks again for a tree whose job left nothing, and then says so", () => {
  const state = { failures: [waiting("a", ["main"], { asked: 1, at: "2027-01-02T00:00:00Z" })] };
  const judge = () =>
    judgeFailures({
      state,
      tries: new Map([["a-failed", { code: "cut_off" }]]),
      settled: {},
      root: "",
      entries: new Map(),
      builders: NO_BUILDERS,
      now: Date.parse("2027-01-02T01:00:00Z"),
    });
  judge();
  expect(state.failures[0].verdict).toBeUndefined();
  state.failures[0].asked = 2;
  judge();
  expect(state.failures[0]).toMatchObject({
    verdict: "unknown",
    reason: "tree_not_tried",
    mark: { mark: "unknown", reason: "tree_not_tried" },
  });
});

it("leaves the failed runs it had no requests for to the next sweep", async () => {
  const run = (id) => ({
    id,
    run_attempt: 1,
    conclusion: "failure",
    created_at: "2027-01-02T00:00:00Z",
  });
  const state = { failures: [], read: { 3.1: "2027-01-02T00:00:00Z" }, wholeRuns: [] };
  const answers = [true, false];
  const read = [];
  const { notes } = await findFailures({
    state,
    runs: [run(4), run(3), run(2)],
    ledgers: {
      read: async ({ id }) => {
        read.push(id);
        return null;
      },
    },
    git: {},
    budget: async () => answers.shift(),
    now: Date.parse("2027-01-02T01:00:00Z"),
  });
  expect(read).toEqual([2]);
  expect(Object.keys(state.read).toSorted()).toEqual(["2.1", "3.1"]);
  // The one it read had published no ledger.
  expect(notes).toEqual([
    "github_budget_spent: 1 failed runs wait for the next sweep.",
    expect.stringMatching(/^ci_proof_ledger_missing: 1 failed runs /u),
  ]);
});

import { expect, it } from "vitest";

import { shadowReport } from "../lib/ci-proof-shadow-report.mjs";
import { findFailures, judgeFailures } from "../lib/ci-proof-shadow-sweep.mjs";
import { treesToTry } from "../lib/ci-proof-tries.mjs";
import { countFailures, markFailure, settleFailure } from "../lib/ci-proof-verdict.mjs";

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
  ["every pass is ended", [ended("function_changed"), ended("input_changed")], { mark: "runs" }],
  ["one pass holds", [ended("function_changed"), unseen, holds], { mark: "skipped", by: 2 }],
  [
    "one pass is unknown",
    [ended("function_changed"), unseen],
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
    entry("1", "repaired", [ended("function_changed")]),
    // Edited since one pass only: the other pass still needed the record.
    entry("2", "repaired", [edited, ended("function_changed")]),
    entry("3", "repaired", [edited]),
    entry("4", "repaired", [holds]),
    entry("5", "repaired", [unseen]),
    entry("6", "unsteady", [holds]),
    entry("7", "undecided", [holds]),
  ];
  expect(countFailures(entries)).toEqual({
    failures: 7,
    verdicts: { repaired: 5, unsteady: 1, undecided: 1 },
    repaired: {
      marked: 2,
      missed: ["4"],
      unknown: { does_not_pass_there: 1 },
      testEdited: 1,
    },
    unsteady: { skipped: 1 },
    unknownVerdicts: {},
  });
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
  expect(markdown).toContain("- `new` ([run](https://github.com/o/r/actions/runs/7)): a");
  expect(JSON.stringify(summary) + markdown).not.toContain("skipped");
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
    judgeFailures({ state, tries: new Map(), settled, root: "", entries: new Map(), now });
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
    ledgers: { read: async ({ id }) => void read.push(id) },
    git: {},
    budget: async () => answers.shift(),
    now: Date.parse("2027-01-02T01:00:00Z"),
  });
  expect(read).toEqual([2]);
  expect(Object.keys(state.read).toSorted()).toEqual(["2.1", "3.1"]);
  expect(notes).toEqual(["github_budget_spent: 1 failed runs wait for the next sweep."]);
});

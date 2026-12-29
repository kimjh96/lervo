import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_TEXT_LIMIT,
  agentMemorySubjectIsKey,
  checksSettled,
  failedCheckLessons,
  failedChecks,
  type CheckRun,
  type FailedCheck,
} from "../src/index.js";

const commit = "e".repeat(40);
const minute = (at: number) => new Date(Date.UTC(2026, 11, 22, 10, at)).toISOString();
const run = (id: string, over: Partial<CheckRun> = {}): CheckRun => ({
  id,
  group: "g1",
  check: over.name ?? "Test",
  name: "Test",
  report: false,
  outcome: "failed",
  startedAt: minute(0),
  completedAt: minute(5),
  ...over,
});
const failure = (check: CheckRun, over: Partial<FailedCheck> = {}): FailedCheck => ({
  check,
  reason: "src/a.ts:1 broke",
  unread: false,
  files: ["src/a.ts"],
  places: [],
  ...over,
});

/** The lessons of failures among the runs of the commit, which are the failures alone by default. */
const lessonsOf = (failures: readonly FailedCheck[], others: readonly CheckRun[] = []) =>
  failedCheckLessons(commit, failures, [...failures.map(({ check }) => check), ...others]);

describe("the checks that failed on a commit (ADR-0896)", () => {
  const later = { startedAt: minute(6), completedAt: minute(9) };
  it.each([
    ["passed on a rerun", "passed", ["other"]],
    ["failed again, as the rerun", "failed", ["2", "other"]],
    ["was cancelled on a rerun, so it stands", "cancelled", ["1", "other"]],
    ["was skipped on a rerun, so it stands", "none", ["1", "other"]],
    ["is still running again, so it stands", null, ["1", "other"]],
  ] as const)("names a run that %s", (_what, outcome, ids) => {
    const runs = [
      run("1"),
      run("2", { ...later, outcome, group: "g2" }),
      run("other", { name: "Lint" }),
    ];
    expect(failedChecks(runs).map(({ id }) => id)).toEqual(ids);
  });

  it("keeps a failure when another check of the same name passed later", () => {
    const namesake = run("2", { ...later, group: "g2", check: "other/Test", outcome: "passed" });
    expect(failedChecks([run("1"), namesake]).map(({ id }) => id)).toEqual(["1"]);
  });

  it("leaves out runs that were only cancelled, skipped, or passed", () => {
    const runs = (["cancelled", "none", "passed", null] as const).map((outcome, at) =>
      run(String(at), { outcome, name: `n${at}` }),
    );
    expect(failedChecks(runs)).toEqual([]);
  });
});

describe("a check that only reports other runs (ADR-0896)", () => {
  const report = (id: string, at: number) =>
    run(id, {
      report: true,
      name: "Gate",
      group: `g${id}`,
      startedAt: minute(at),
      completedAt: null,
    });

  it("is left out when a check that ran failed", () => {
    expect(failedChecks([report("2", 1), run("1"), report("3", 2)]).map(({ id }) => id)).toEqual([
      "1",
    ]);
  });

  it("counts once, by its newest words, when nothing else failed", () => {
    const passed = run("1", { outcome: "passed" });
    expect(failedChecks([report("3", 2), report("2", 1), passed]).map(({ id }) => id)).toEqual([
      "3",
    ]);
  });
});

describe("when the checks of a commit are settled (ADR-0896)", () => {
  const open = { outcome: null, completedAt: null } as const;
  const report = run("hold", { ...open, check: "app/Summary", name: "Summary", report: true });
  it.each([
    ["every run ended", [run("1", { outcome: "passed" })], true],
    ["a run failed and only a report is open", [run("1"), report], true],
    ["nothing failed and a report is open", [run("1", { outcome: "passed" }), report], false],
    ["only a report failed and another is open", [run("1", { report: true }), report], false],
    ["a run failed and another still runs", [run("1"), run("2", { ...open, name: "Lint" })], false],
    [
      "a failure passed on a rerun and a report is open",
      [run("1"), run("2", { startedAt: minute(6), outcome: "passed" }), report],
      false,
    ],
  ] as const)("when %s", (_what, runs, settled) => {
    expect(checksSettled(runs)).toBe(settled);
  });
});

describe("what a failed check teaches (ADR-0896)", () => {
  it("names the check, the commit, and the reason, under a subject of its own", () => {
    const [lesson, ...rest] = lessonsOf([failure(run("1"))]);
    expect(rest).toEqual([]);
    expect(lesson).toMatchObject({
      text: 'Check "Test" failed at eeeeeeeee: src/a.ts:1 broke',
      files: ["src/a.ts"],
    });
    expect(agentMemorySubjectIsKey(lesson!.subject)).toBe(true);
  });

  it("carries where it failed beside the change's files (ADR-1074)", () => {
    const [lesson] = lessonsOf([failure(run("1"), { places: ["test/other.test.ts"] })]);
    expect(lesson).toMatchObject({ files: ["src/a.ts"], places: ["test/other.test.ts"] });
  });

  it("keeps one subject when only a line number or a duration changed", () => {
    const subject = (reason: string) => lessonsOf([failure(run("1"), { reason })])[0]!.subject;
    expect(subject("a.ts:1 took 20ms")).toBe(subject("a.ts:7 took 31ms"));
    expect(subject("a.ts:1 took 20ms")).not.toBe(subject("b.ts:1 took 20ms"));
  });

  it("keeps the last whole lines within the bound and says how many it left out", () => {
    const reason = Array.from({ length: 60 }, (_, at) => `line ${at} ${"x".repeat(40)}`).join("\n");
    const { text } = lessonsOf([failure(run("1"), { reason })])[0]!;
    expect([...text].length).toBeLessThanOrEqual(AGENT_MEMORY_TEXT_LIMIT);
    const kept = text.match(/line \d+/gu)!;
    expect(kept.at(-1)).toBe("line 59");
    expect(text).toContain(`[${60 - kept.length} earlier lines not kept]`);
  });

  it("tells a reason that could not be read from one that was not given", () => {
    const text = (over: Partial<FailedCheck>) =>
      lessonsOf([failure(run("1"), { reason: null, ...over })])[0]!.text;
    expect(text({ unread: true })).toContain("its reason could not be read.");
    expect(text({ unread: false })).toContain("it gave no reason.");
  });

  it("names a later check of the group with no file as a follower, not a lesson", () => {
    const after = { startedAt: minute(6), completedAt: minute(7) };
    const summary = failure(run("2", { ...after, name: "Summary" }), { files: [] });
    const lessons = lessonsOf([summary, failure(run("1"))]);
    expect(lessons.map(({ text }) => text)).toEqual([
      'Check "Test" failed at eeeeeeeee: src/a.ts:1 broke Then failed: Summary.',
    ]);
  });

  it("keeps one subject when only the commit a reason prints differs", () => {
    const subjectOf = (sha: string) =>
      lessonsOf([failure(run("1"), { reason: `${sha} does not merge` })])[0]?.subject;
    expect(subjectOf("a4346cf58de4")).toBe(subjectOf("bd9c0f8e1277"));
  });

  it("keeps two failures that say the same as one lesson", () => {
    const again = failure(run("2", { group: "g2" }), { reason: "src/a.ts:9 broke" });
    expect(lessonsOf([failure(run("1")), again])).toHaveLength(1);
  });

  it("keeps a later check that names a file, and one whose start is unknown", () => {
    const after = { startedAt: minute(6), completedAt: minute(7) };
    const own = failure(run("2", { ...after, name: "Lint" }));
    const unknown = failure(run("3", { startedAt: null, name: "Audit" }), { files: [] });
    const names = lessonsOf([own, failure(run("1")), unknown]).map(
      ({ text }) => /"(.+?)"/u.exec(text)?.[1],
    );
    expect(names).toEqual(["Audit", "Test", "Lint"]);
  });
});

describe("a check that failed after a cancelled run (ADR-0896)", () => {
  const cancelled = (over: Partial<CheckRun> = {}) =>
    run("0", { name: "Build", outcome: "cancelled", completedAt: minute(2), ...over });
  const summary = (over: Partial<FailedCheck> = {}) =>
    failure(run("2", { name: "Summary", startedAt: minute(3) }), {
      reason: "a job did not pass",
      files: [],
      ...over,
    });

  it("teaches nothing when it only followed the cancelled run", () => {
    expect(lessonsOf([summary()], [cancelled()])).toEqual([]);
  });

  it.each([
    ["names a file", summary({ files: ["src/a.ts"] }), cancelled()],
    ["ran in another attempt", summary(), cancelled({ group: "g0" })],
    ["started before the cancelled run ended", summary(), cancelled({ completedAt: minute(4) })],
  ])("keeps its lesson when it %s", (_what, failed, other) => {
    expect(lessonsOf([failed], [other])).toHaveLength(1);
  });

  it("keeps its lesson when its reason could not be read, since it may name a file", () => {
    const texts = lessonsOf([summary({ reason: null, unread: true })], [cancelled()]);
    expect(texts.map(({ text }) => text)).toEqual([
      expect.stringContaining("its reason could not be read."),
    ]);
  });

  it("is still named by the failure it followed", () => {
    const cause = failure(run("1", { completedAt: minute(1) }));
    const texts = lessonsOf([summary(), cause], [cancelled()]).map(({ text }) => text);
    expect(texts).toEqual([expect.stringContaining("Then failed: Summary.")]);
  });
});

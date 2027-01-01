import { describe, expect, it } from "vitest";

import { findingText, timeReport } from "../lib/ci-time-text.mjs";

const AT = "2027-01-01T00:00:00.000Z";
const finding = (kind, more) => ({
  id: 3,
  at: AT,
  kind,
  subject: "x",
  from: "a".repeat(40),
  to: "b".repeat(40),
  beforeMs: 60_000,
  afterMs: 90_000,
  causes: [],
  ...more,
});
const cause = (number, more) => ({
  number,
  branch: `ada/${number}`,
  title: "fix: a",
  why: "changed the test",
  ...more,
});
const said = (kind, more) => findingText(finding(kind, more)).split("\n")[2];

describe("what the time watch says (ADR-1224)", () => {
  it("gives a finding its code, numbers, commits, and causes", () => {
    const text = findingText(
      finding("suite", {
        causes: [cause(7, { grownMs: 12_000 }), cause(8)],
        unnamedMs: 2_000,
      }),
    );
    expect(text).toBe(
      [
        `### 3. ci_time_suite, seen ${AT}`,
        "",
        "All test files together take 1.5 min, up from 1.0 min. The pace of each run is taken out.",
        "Between aaaaaaaaaa and bbbbbbbbbb:",
        "",
        "- #7 ada/7: changed the test, 12.0 s more. fix: a",
        "- #8 ada/8: changed the test. fix: a",
        "- 2.0 s more in files that no pull request between changed.",
      ].join("\n"),
    );
  });

  it("says what grew in each kind", () => {
    expect(said("slowed_file")).toMatch(/^Test file x takes 90\.0 s, up from 60\.0 s\./u);
    expect(said("slow_new_file")).toBe("New test file x takes 90.0 s in two runs in a row.");
    expect(said("pace", { ratio: 1.204 })).toMatch(/^Every test file takes about 20% longer/u);
    expect(said("slower_job", { pace: null })).toBe(
      "The job x takes 1.5 min on landings and main, up from 1.0 min. No other step of the job tells the speed of its machine, so a slow machine can be the cause.",
    );
    expect(said("slower_job", { pace: 1 })).toMatch(/so a slow machine is not the cause\.$/u);
    expect(said("slow_machine", { ratio: 1.3 })).toMatch(
      /up from 1\.0 min, and it stays so\. Its other steps take 1\.30 times as long too\./u,
    );
    expect(said("runner_wait")).toMatch(/^Jobs of landings and main wait 1\.5 min for a runner\./u);
  });

  it("calls a cause unknown, and names eight of many", () => {
    expect(findingText(finding("pace", { ratio: 1.2 }))).toContain("- Cause unknown:");
    const wait = findingText(finding("runner_wait", { from: undefined, to: undefined }));
    expect(wait).not.toMatch(/Cause unknown|Between/u);
    const slow = finding("slow_machine", { ratio: 1.3, from: undefined, to: undefined });
    expect(findingText(slow)).not.toMatch(/Cause unknown|Between/u);
    const many = Array.from({ length: 10 }, (_, index) => cause(index + 1));
    const text = findingText(finding("suite", { causes: many, unnamedMs: 0 }));
    expect(text).toContain("#8 ada/8");
    expect(text).not.toContain("#9 ada/9");
    expect(text.split("\n").at(-1)).toBe("- 2 more pull requests, in the state of the sweep.");
  });

  it("reports only what is new, with the counts and the notes", () => {
    const state = {
      runs: [1, 2],
      suite: { value: 120_000 },
      samples: [1],
      notes: ["a note"],
      findings: [
        finding("runner_wait", { id: 1 }),
        finding("suite"),
        finding("pace", { ratio: 2 }),
      ],
    };
    const report = timeReport(state, 1);
    expect(report.split("\n").slice(0, 7)).toEqual([
      "## Test and check times",
      "",
      "- Whole runs of main compared: 2",
      "- All test files together: 2.0 min at the least since the last step",
      "- Landings and main runs whose jobs are compared: 1",
      "- a note",
      "",
    ]);
    expect(report).not.toContain("ci_time_runner_wait");
    expect(report).toContain("tied to it.\n\n### 3. ci_time_pace");
  });
});

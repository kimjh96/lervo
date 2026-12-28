import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  countRepeatOutcomes,
  judgeAgentMemoryTargets,
  measureRepeatedMistakes,
  type CorrectionRate,
} from "@lervo/repository-knowledge";
import type { AgentMemoryReport } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { formatAgentMemoryReport, gitChangedPaths } from "../src/agent-memory-report-command.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-report-command-"));
  roots.push(root);
  const git = async (...args: string[]) =>
    (
      await execute("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args])
    ).stdout.trim();
  await git("init", "-q", "-b", "main");
  const commit = async (path: string, message: string) => {
    await writeFile(resolve(root, path), message);
    await git("add", path);
    await git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  return { root, git, commit };
}

function io(root: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { value, stdout, stderr };
}

describe("lervo agent memory report (ADR-0726)", () => {
  it("reads a merge's paths against its first parent, a short commit in full, and leaves out one Git lacks", async () => {
    const { root, git, commit } = await repository();
    const base = await commit("base.txt", "base");
    await git("switch", "-q", "-c", "side");
    await commit("side.txt", "side");
    await git("switch", "-q", "main");
    const plain = await commit("main.txt", "main");
    await git("merge", "-q", "--no-ff", "-m", "merge", "side");
    const merge = await git("rev-parse", "HEAD");
    const missing = "f".repeat(40);

    const paths = await gitChangedPaths(root)([merge, plain.slice(0, 12), base, missing]);

    expect(paths.get(merge)).toEqual(["side.txt"]);
    expect(paths.get(plain.slice(0, 12))).toEqual(["main.txt"]);
    expect(paths.get(base)).toEqual(["base.txt"]);
    expect(paths.has(missing)).toBe(false);
    expect(await gitChangedPaths(root)([])).toEqual(new Map());
  });

  it("prints each measure with its target, and names the ones it does not compute", async () => {
    const { root, commit } = await repository();
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_memoryreport01" }));
    await commit("README.md", "init");
    const range = ["--since", "2026-12-01", "--until", "2026-12-02T00:00Z"];

    const json = io(root);
    expect(await runAgentCommand(["memory", "report", ...range, "--json"], json.value)).toBe(0);
    const report = JSON.parse(json.stdout.join(""));
    expect(report).toMatchObject({
      schemaVersion: 1,
      since: "2026-12-01T00:00:00.000Z",
      until: "2026-12-02T00:00:00.000Z",
      corrections: { all: { works: 0, corrected: 0, share: null } },
      targets: {
        withLesson: { verdict: "too_few" },
        repeated: { verdict: "too_few" },
        used: { delivered: 0, verdict: "too_few" },
        unusedAgents: { received: 0, verdict: "too_few" },
        size: { deliveries: 0, over: 0, verdict: "too_few" },
        cost: { hooks: 0, wallP95: null, cpuP95: null, verdict: "too_few" },
        store: { weeks: [], target: null, notices: 0, verdict: "too_few" },
        flatness: { verdict: "too_few" },
      },
      notMeasured: ["whole hook p95 against its baseline"],
    });

    const text = io(root);
    expect(await runAgentCommand(["memory", "report", ...range], text.value)).toBe(0);
    const lines = text.stdout.join("");
    expect(lines).toContain(
      "Not measured, as no event records how long a whole hook ran: whole hook p95 against its baseline. Its target is on the performance page; lervo terminal hook-times reports each day.",
    );
    expect(lines).toContain(
      "Memory characters per delivery: session_start none (0), tool_call none (0), prompt none (0); target every delivery within its budget; fewer than 30 deliveries with memory, so not judged.",
    );
    expect(lines).toContain(
      "Memory selection per hook at p95: none wall, none CPU, over 0 timed hooks; only tool hooks are timed, and CPU counts every thread of the hook process but no Git child process; target at most 20.0 ms each; fewer than 30 timed hooks, so not judged.",
    );
    expect(lines).toContain(
      "Live agent memory by week from --since: no full week yet; 0 growth notices; target week 4 growth at most a quarter of week 1's (none bytes), with no growth notice; fewer than 4 full weeks, so not judged.",
    );
    // Every measure it computes ends with its target; with no data, none is judged (Bora, #1372).
    expect(lines).toContain(
      "target at most 50.0% of the rate before (none); fewer than 30 works with a lesson, so not judged.",
    );
    expect(lines).toMatch(
      /Repeated a mistake its agent was corrected for on other work: 0 of 0 judged corrections \(none\); .*fewer than 30 judged corrections, so not judged\./u,
    );
    expect(lines).toContain(
      "Lessons used: 0 of 0 texts delivered (none); a text in a session that never acknowledged counts as not used; target at least 25.0%; fewer than 30 texts delivered, so not judged.",
    );
    expect(lines).toContain(
      "used none: none, of 0; target none; no agent was given 5 texts, so not judged.",
    );
    expect(lines).not.toMatch(/: met\./);
  });

  it("judges no lesson target over fewer than 30 works on the same paths before the lessons", () => {
    const outcomes = countRepeatOutcomes([]);
    const repeated = measureRepeatedMistakes({
      ...outcomes,
      repeats: 6,
      same_change: 2,
      different: 28,
      unknown: 1,
      unquoted: 2,
      first: 3,
      no_reason: 4,
      unjudged: 5,
    });
    const baselineRepeated = measureRepeatedMistakes({ ...outcomes, repeats: 40, different: 60 });
    const rate = (works: number, corrected: number): CorrectionRate => ({
      works,
      corrected,
      share: works === 0 ? null : corrected / works,
    });
    const line = (beforeLesson: CorrectionRate, start = "- With a lesson on its paths:") => {
      const corrections = {
        all: rate(31, 12),
        pathsUnread: 0,
        withLesson: rate(30, 12),
        beforeLesson,
        withoutLesson: rate(1, 0),
      };
      const report: AgentMemoryReport = {
        since: "2026-12-06T00:00:00.000Z",
        until: "2026-12-07T00:00:00.000Z",
        corrections,
        repeated,
        baseline: {
          since: "2026-12-15T14:19:00.000Z",
          until: "2026-12-22T14:19:00.000Z",
          repeated: baselineRepeated,
        },
        use: { byAgent: {}, bySubject: {}, byReceiver: {} },
        targets: judgeAgentMemoryTargets({
          corrections,
          repeated,
          baselineRepeated,
          byReceiver: {},
          since: "2026-12-06T00:00:00.000Z",
          until: "2026-12-07T00:00:00.000Z",
          deliveries: [],
          sizes: [],
          notices: 0,
        }),
      };
      return formatAgentMemoryReport(report)
        .split("\n")
        .find((text) => text.startsWith(start));
    };
    // One work before the lessons, corrected, would make 40% look met against a 50% target.
    expect(line(rate(1, 1))).toBe(
      "- With a lesson on its paths: 12 of 30 (40.0%); target at most 50.0% of the rate before (50.0%); fewer than 30 works on the same paths before the lessons, so not judged.",
    );
    expect(line(rate(30, 30))).toBe(
      "- With a lesson on its paths: 12 of 30 (40.0%); target at most 50.0% of the rate before (50.0%): met.",
    );
    expect(line(rate(30, 30), "- Repeated a mistake")).toBe(
      "- Repeated a mistake its agent was corrected for on other work: 6 of 36 judged corrections (16.7%); of 51 corrections, 3 had none before them and 12 have no answer (4 without kept words, 5 not judged, 3 unclear), so the share lies between 12.5% and 37.5%; target at most 50.0% of the baseline's 40.0% (20.0%), from 100 judged corrections in 2026-12-15T14:19:00.000Z to 2026-12-22T14:19:00.000Z; the corrections without an answer could turn it either way, so not judged.",
    );
  });

  it("refuses a window without a start, an unreadable time, or one that ends before it starts", async () => {
    const { root } = await repository();
    for (const [args, message] of [
      [[], "Specify report --since <time>."],
      [["--since", "yesterday"], "--since is a date or an ISO 8601 time."],
      [["--since", "2026-12-02", "--until", "2026-12-01"], "--since must come before --until."],
    ] as const) {
      const { value, stderr } = io(root);
      expect(await runAgentCommand(["memory", "report", ...args], value)).toBe(1);
      expect(stderr.join("")).toContain(message);
      expect(stderr.join("")).toContain("lervo agent memory report --since <time>");
    }
  });
});

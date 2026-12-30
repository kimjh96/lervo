// ADR-1151: a suite that failed in the background band is judged once more outside it.
import type { RunVerificationSuiteOptions } from "@lervo/verification";
import { expect, it, vi } from "vitest";

import {
  suiteJudgedOutsideTheBand,
  type SuiteJudgmentPorts,
} from "../src/suite-outside-the-band.js";

type Status = "passed" | "failed" | "cancelled";
type Command = { status: string; exitCode?: number | null };
const PROGRAM = { command: "turbo", args: ["run", "test"] };
const OPTIONS: RunVerificationSuiteOptions = { runnerVariables: { ENCLOSING: "transaction" } };

const answer = (status: Status, command: Command, contentHash: string) => ({
  result: { status, commands: [{ exitCode: null, ...command }] },
  resultArtifact: { contentHash },
});
const PASSED = answer("passed", { status: "passed", exitCode: 0 }, "sha256:passed");
const FAILED = answer("failed", { status: "failed", exitCode: 1 }, "sha256:failed");

function suite(answers: unknown[], platform: NodeJS.Platform = "darwin") {
  const programs: unknown[] = [];
  const told: string[] = [];
  const stop = new AbortController();
  const run = vi.fn(async (_input: unknown, options: RunVerificationSuiteOptions = {}) => {
    const { startedAs, ...rest } = options;
    expect(rest).toEqual(OPTIONS);
    programs.push(startedAs?.(PROGRAM) ?? PROGRAM);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const judged = () =>
    suiteJudgedOutsideTheBand(
      { suite: { suiteId: "gate" }, signal: stop.signal } as never,
      OPTIONS,
      {
        run,
        report: (text: string) => void told.push(text),
        platform,
      } as unknown as SuiteJudgmentPorts,
    );
  return { judged, programs, told, stop };
}
const AS_AN_APPLICATION = {
  command: "/usr/sbin/taskpolicy",
  args: ["-a", "turbo", "run", "test"],
};

it.each([
  ["knowledge_verification_failed", FAILED],
  ["knowledge_verification_timed_out", answer("failed", { status: "timed_out" }, "sha256:failed")],
])("runs a suite that ended with %s once more as an application", async (code, first) => {
  const { judged, programs, told } = suite([first, PASSED]);
  expect(await judged()).toBe(PASSED);
  expect(programs).toEqual([PROGRAM, AS_AN_APPLICATION]);
  expect(told).toEqual([
    `verification_judged_again: The suite gate failed in the background (${code}, result sha256:failed). Lervo ran it once more with an application's share of the Mac: passed after 0 s`,
  ]);
});

it("lets the second failure stand, and runs no third time", async () => {
  const second = answer("failed", { status: "failed", exitCode: 2 }, "sha256:second");
  const { judged, programs, told } = suite([FAILED, second]);
  expect(await judged()).toBe(second);
  expect(programs).toHaveLength(2);
  expect(told[0]).toContain(": failed after");
});

it.each([
  ["passed", PASSED],
  ["was cancelled", answer("cancelled", { status: "cancelled" }, "sha256:c")],
  ["had no program to start", answer("failed", { status: "execution_error" }, "sha256:e")],
  ["missed a program", answer("failed", { status: "failed", exitCode: 127 }, "sha256:m")],
])("runs a suite once that %s", async (_why, only) => {
  const { judged, programs, told } = suite([only]);
  expect(await judged()).toBe(only);
  expect(programs).toEqual([PROGRAM]);
  expect(told).toEqual([]);
});

it("runs a failed suite once where no background band is, and once the cycle stopped", async () => {
  const elsewhere = suite([FAILED], "linux");
  expect(await elsewhere.judged()).toBe(FAILED);
  const stopped = suite([FAILED]);
  stopped.stop.abort();
  expect(await stopped.judged()).toBe(FAILED);
  expect([...elsewhere.told, ...stopped.told]).toEqual([]);
});

it("says that a second run did not finish, and fails as it did", async () => {
  const changed = new Error("the sources changed");
  const { judged, told } = suite([FAILED, changed]);
  await expect(judged()).rejects.toBe(changed);
  expect(told[0]).toContain(": unfinished after");
});

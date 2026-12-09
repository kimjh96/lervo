// The ADE layout and motion jobs run their checks through `scripts/run-checks.mjs`, which must keep
// going after a check fails and fail the job when any check did, a check killed by a signal
// included; until #1548 a `&&` chain hid every failure after the first (Orin, pli_9b7169a1). The
// runner reads its checks beside itself, so each case copies it next to small checks of its own.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "../scripts/run-checks.mjs");

const directory = mkdtempSync(join(tmpdir(), "run-checks-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
copyFileSync(RUNNER, join(directory, "run-checks.mjs"));
writeFileSync(join(directory, "fail.mjs"), "process.exit(3);\n");
writeFileSync(join(directory, "killed.mjs"), "process.kill(process.pid, 'SIGKILL');\n");
// Each passing check leaves a mark that it ran, so a case sees whether the runner reached it.
writeFileSync(
  join(directory, "pass.mjs"),
  "import { writeFileSync } from 'node:fs';\nwriteFileSync(`${process.argv[1]}.ran`, '');\n",
);

const run = (...names: string[]) => {
  rmSync(join(directory, "pass.mjs.ran"), { force: true });
  const result = spawnSync(process.execPath, [join(directory, "run-checks.mjs"), ...names], {
    encoding: "utf8",
  });
  return { ...result, ran: existsSync(join(directory, "pass.mjs.ran")) };
};

describe("run-checks", () => {
  it("runs the checks after one that fails, and fails the run naming it", () => {
    const result = run("fail.mjs", "pass.mjs");
    expect(result.status).toBe(1);
    expect(result.ran).toBe(true);
    expect(result.stderr).toContain("checks failed (1 of 2): fail.mjs (exit 3)");
  });

  it("fails the run when a check is killed by a signal", () => {
    const result = run("pass.mjs", "killed.mjs");
    expect(result.status).toBe(1);
    expect(result.ran).toBe(true);
    expect(result.stderr).toContain("checks failed (1 of 2): killed.mjs (SIGKILL)");
  });

  it("counts every failed check", () => {
    const result = run("fail.mjs", "killed.mjs", "pass.mjs");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "checks failed (2 of 3): fail.mjs (exit 3), killed.mjs (SIGKILL)",
    );
  });

  it("passes only when every check passes", () => {
    const result = run("pass.mjs");
    expect(result.status).toBe(0);
    expect(result.ran).toBe(true);
    expect(result.stdout).toContain("checks passed: 1 of 1");
  });

  it("refuses to run no check", () => {
    expect(run().status).toBe(2);
  });
});

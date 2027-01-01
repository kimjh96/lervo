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
  "import { writeFileSync } from 'node:fs';\nwriteFileSync(`${process.argv[1]}.ran`, '');\nconsole.log(`given ${JSON.stringify(process.argv.slice(2))}`);\n",
);
// Writes its own mark, then waits up to 10 s for the other part's.
writeFileSync(
  join(directory, "meet.mjs"),
  `import { existsSync, writeFileSync } from "node:fs";
const other = { "--part=1/2": "--part=2/2", "--part=2/2": "--part=1/2" }[process.argv[2]];
const mark = (part) => process.argv[1] + part.replace("/", "of");
writeFileSync(mark(process.argv[2]), "");
for (let tries = 0; !existsSync(mark(other)); tries += 1) {
  if (tries === 1_000) process.exit(4);
  await new Promise((done) => setTimeout(done, 10));
}
console.log("met");
`,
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

  it("gives an option to the check named before it alone", () => {
    const result = run("pass.mjs", "pass.mjs", "--part=1/2");
    expect(result.status).toBe(0);
    expect(result.stdout.match(/given .*/gu)).toEqual(["given []", 'given ["--part=1/2"]']);
    expect(result.stdout).toContain("checks passed: 2 of 2");
  });

  it("runs as many checks beside each other as asked, and names whose each line is", () => {
    // Each of the two waits for the other's mark, so one after the other they would never end.
    const result = run("--at-once=2", "meet.mjs", "--part=1/2", "meet.mjs", "--part=2/2");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").toSorted()).toEqual([
      "",
      "[meet.mjs --part=1/2] met",
      "[meet.mjs --part=2/2] met",
      "checks passed: 2 of 2",
    ]);
  });

  it("runs every check beside others too, and names each that failed in order", () => {
    const result = run("fail.mjs", "killed.mjs", "pass.mjs", "--at-once=2");
    expect(result.status).toBe(1);
    expect(result.ran).toBe(true);
    expect(result.stderr).toContain(
      "checks failed (2 of 3): fail.mjs (exit 3), killed.mjs (SIGKILL)",
    );
  });

  it("refuses to run no check", () => {
    expect(run().status).toBe(2);
    expect(run("--part=1/2", "pass.mjs").status).toBe(2);
    expect(run("pass.mjs", "--at-once=0").status).toBe(2);
  });
});

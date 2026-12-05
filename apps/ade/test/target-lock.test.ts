import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error The lock is a plain build script without type declarations.
import { takeTargetLock } from "../scripts/target-lock.mjs";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function directory(prefix: string): string {
  const made = mkdtempSync(join(tmpdir(), prefix));
  directories.push(made);
  return made;
}

const wrapper = resolve(__dirname, "../scripts/with-shared-target.mjs");

/** Runs `script` through the wrapper with the build cache at `target`, as a worktree would. */
function wrapped(target: string, script: string): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [wrapper, process.execPath, "-e", script], {
      env: { ...process.env, CARGO_TARGET_DIR: target },
      stdio: "ignore",
    });
    child.on("exit", (code) => done(code));
  });
}

describe("one command at a time in the shared Rust build cache (pli_49a054d0)", () => {
  it("lets a second taker wait while the first holds the lock, and take it once released", () => {
    const target = directory("lervo-target-lock-");
    const release = takeTargetLock(target);
    expect(release).not.toBeNull();
    expect(takeTargetLock(target, { waitMs: 0 })).toBeNull();
    release();
    const again = takeTargetLock(target, { waitMs: 0 });
    expect(again).not.toBeNull();
    again();
  });

  it("takes over a lock whose holder ended", () => {
    const target = directory("lervo-target-lock-");
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    mkdirSync(join(target, ".lervo-command.lock"));
    writeFileSync(join(target, ".lervo-command.lock", "pid"), `${ended}\n`);
    const release = takeTargetLock(target, { waitMs: 0 });
    expect(release).not.toBeNull();
    release();
  });

  it("never lets two worktrees' commands overlap, so a test never runs another's fresh binary", async () => {
    const target = directory("lervo-target-lock-");
    const log = join(directory("lervo-target-log-"), "runs");
    writeFileSync(log, "");
    // Each command marks its start, holds for a while as a build and its tests would, and marks
    // its end.
    const command = (name: string) =>
      `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"start ${name}\\n");` +
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,700);` +
      `fs.appendFileSync(${JSON.stringify(log)},"end ${name}\\n");`;
    const codes = await Promise.all([wrapped(target, command("a")), wrapped(target, command("b"))]);
    expect(codes).toEqual([0, 0]);
    const lines = readFileSync(log, "utf8").trim().split("\n");
    expect(lines).toHaveLength(4);
    // Whichever started first ended before the other started.
    expect(lines[1]?.startsWith("end")).toBe(true);
    expect(lines[0]?.slice(6)).toBe(lines[1]?.slice(4));
  }, 20_000);
});

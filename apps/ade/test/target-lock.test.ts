import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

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
const lock = pathToFileURL(resolve(__dirname, "../scripts/target-lock.mjs")).href;

/**
 * A folder whose `cargo` only names its version, which is all a command asks it before it takes an
 * empty cache over. The real one is rustup's, and in the ADE it first downloads the pinned toolchain
 * on a machine without it, so these tests of the lock would fail with the network.
 */
function cargoFolder(): string {
  const bin = directory("lervo-target-cargo-");
  writeFileSync(join(bin, "cargo"), "#!/bin/sh\necho cargo 1.0.0\n", { mode: 0o755 });
  return bin;
}

/**
 * Runs node with `args` and the build cache at `target`, as a worktree would; its exit code. What it
 * says of a failure goes to the test's own output.
 */
function node(target: string, args: string[]): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, {
      env: {
        ...process.env,
        CARGO_TARGET_DIR: target,
        PATH: [cargoFolder(), process.env["PATH"]].join(delimiter),
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.on("exit", (code) => done(code));
  });
}

/** Node code that marks its start in `log`, holds as a build and its tests would, and marks its end. */
const holding = (log: string, name: string) =>
  `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},"start ${name}\\n");` +
  `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);` +
  `fs.appendFileSync(${JSON.stringify(log)},"end ${name}\\n");`;

/** Whether the runs in `log` never overlapped: each start is followed by its own end. */
function oneAtATime(log: string): boolean {
  const lines = readFileSync(log, "utf8").trim().split("\n");
  for (let index = 0; index < lines.length; index += 2) {
    const [start, end] = [lines[index], lines[index + 1]];
    if (!start?.startsWith("start ") || end !== `end ${start.slice(6)}`) return false;
  }
  return true;
}

function logFile(): string {
  const log = join(directory("lervo-target-log-"), "runs");
  writeFileSync(log, "");
  return log;
}

describe("one command at a time in the shared Rust build cache (pli_49a054d0)", () => {
  it("never lets worktrees' commands overlap, so a test never runs another's fresh binary", async () => {
    const target = directory("lervo-target-lock-");
    const log = logFile();
    const codes = await Promise.all(
      ["a", "b", "c"].map((name) =>
        node(target, [wrapper, process.execPath, "-e", holding(log, name)]),
      ),
    );
    expect(codes).toEqual([0, 0, 0]);
    expect(oneAtATime(log)).toBe(true);
  }, 30_000);

  it("holds the cache for a whole bundle or measurement, against another worktree's test", async () => {
    const target = directory("lervo-target-lock-");
    const log = logFile();
    // A script that runs itself again under the lock, as `bundle-app.mjs` does, then builds.
    const script = join(directory("lervo-target-script-"), "bundle.mjs");
    writeFileSync(
      script,
      `import { createRequire } from "node:module";\n` +
        `import { rerunHolding } from ${JSON.stringify(lock)};\n` +
        `const require = createRequire(import.meta.url);\n` +
        `const held = rerunHolding(${JSON.stringify(script)}, [], process.env, process.env.CARGO_TARGET_DIR);\n` +
        `if (held !== null) process.exit(held);\n${holding(log, "bundle")}\n`,
    );
    const codes = await Promise.all([
      node(target, [script]),
      node(target, [wrapper, process.execPath, "-e", holding(log, "test")]),
    ]);
    expect(codes).toEqual([0, 0]);
    expect(oneAtATime(log)).toBe(true);
  }, 30_000);

  it("lets a command that holds the cache run the wrapper again without waiting on itself", async () => {
    const target = directory("lervo-target-lock-");
    const inner = `require("child_process").execFileSync(process.execPath,[${JSON.stringify(wrapper)},process.execPath,"-e",""])`;
    const started = Date.now();
    expect(await node(target, [wrapper, process.execPath, "-e", inner])).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);

  it("leaves no lock behind when its holder dies, so the next command runs at once", async () => {
    const target = directory("lervo-target-lock-");
    const dies = `process.kill(process.pid,"SIGKILL")`;
    expect(await node(target, [wrapper, process.execPath, "-e", dies])).not.toBe(0);
    const started = Date.now();
    expect(await node(target, [wrapper, process.execPath, "-e", ""])).toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 20_000);
});

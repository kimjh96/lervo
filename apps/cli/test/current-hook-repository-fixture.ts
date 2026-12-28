// A committed repository whose terminal hooks are the ones this source writes, and the CLI on it.
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { vi } from "vitest";

import { runCli as runUnisolatedCli } from "../src/main.js";
import {
  applyTerminalIntegrationStage,
  planTerminalIntegrationStage,
} from "../src/terminal-integration-stage.js";
import * as terminalRuntime from "../src/terminal-runtime.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

const runCli = withIsolatedUpgradeHost(runUnisolatedCli);
const run = promisify(execFile);
const roots: string[] = [];

/** Undoes what the fixture stubbed and removes its folders; a test file calls it after each test. */
export async function removeCurrentHookRepositories(): Promise<void> {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

export const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

export async function cli(
  cwd: string,
  args: string[],
  stdin?: string,
): Promise<{ code: number; stdout: string }> {
  const out: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => out.push(message),
    stderr: (message) => out.push(message),
    ...(stdin === undefined ? {} : { stdin: async () => stdin }),
  });
  return { code, stdout: out.join("") };
}

/** The repository stands in a folder whose name a shell would split. */
export async function currentHookRepository(): Promise<{ base: string; main: string }> {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-hook-repair-")));
  roots.push(base);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(base, "state"));
  // ADR-0539: an installed CLI publishes the host hook runtime at startup; runCli skips bin.ts.
  vi.spyOn(terminalRuntime, "hostTerminalHookReaderCurrent").mockResolvedValue(true);
  const main = resolve(base, "main project");
  await git(base, "init", "-q", "--initial-branch", "main", main);
  await writeFile(resolve(main, "main.ts"), "export const value = true;\n");
  const started = await cli(main, ["init", "--minimal", "--name", "argo-fixture"]);
  if (started.code !== 0) throw new Error(started.stdout);
  await applyTerminalIntegrationStage({
    repositoryRoot: main,
    prepared: await planTerminalIntegrationStage(main),
    now: new Date("2026-09-30T00:00:00Z"),
  });
  await git(main, "add", "-A");
  await git(main, "commit", "-q", "-m", "base");
  return { base, main };
}

/** Runs a command as a person pastes it: a shell splits its words, and the folder is another. */
export async function paste(command: string, folder: string): Promise<void> {
  const { stdout } = await run("sh", ["-c", `printf '%s\\0' ${command}`]);
  const [program, ...args] = stdout.split("\0").slice(0, -1);
  if (program !== "lervo") throw new Error(`Not a command of Lervo: ${command}`);
  await cli(folder, args);
}

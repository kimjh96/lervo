// Which commands the entry restarts where an application is scheduled, and when (ADR-1208).
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Writable } from "node:stream";
import { promisify } from "node:util";

import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";

import { BACKGROUND_MARK } from "../src/background-mark.js";
import { cliUsage } from "../src/cli-usage.js";
import {
  BAND_ENTERED_VARIABLE,
  WAITED_COMMANDS,
  type WaitedCommandHost,
  waitedCommandCall,
} from "../src/waited-command-band.js";

const NODE = { command: "/node", args: ["--flag", "/cli/bin.js"] };
const BUSY_MAC: WaitedCommandHost = {
  platform: "darwin",
  pid: 41,
  environment: {},
  load: 30,
  cores: 10,
  canReplace: () => true,
};
const restarted = (command: string, host: Partial<WaitedCommandHost> = {}) =>
  waitedCommandCall(NODE, command.split(" "), { ...BUSY_MAC, ...host }) !== null;

describe("the restart of a command an agent waits for", () => {
  it("runs the same Node, flags, and arguments in the application band", () => {
    expect(waitedCommandCall(NODE, ["work", "list", "--json"], BUSY_MAC)).toEqual({
      command: "/usr/sbin/taskpolicy",
      args: ["-a", "/node", "--flag", "/cli/bin.js", "work", "list", "--json"],
    });
  });

  it("leaves out a command nobody waits for and one whose work grows with the repository", () => {
    for (const command of [
      "work wait-runner /run",
      "work tested --check x",
      "knowledge lint",
      "knowledge query words",
      "knowledge rules violations",
      "knowledge worker --once",
      "application serve",
      "host follow",
      "--version",
    ])
      expect([command, restarted(command)]).toEqual([command, false]);
    expect(restarted("knowledge rules")).toBe(true);
    expect(restarted("knowledge rules --json")).toBe(true);
    expect(restarted("knowledge rules show rule_1")).toBe(true);
  });

  it("names only commands the CLI has", () => {
    // The usage text gives a command's first two words, and its further words in the same line.
    const lines = cliUsage.split("\n").map((line) => line.trim());
    const unknown = WAITED_COMMANDS.filter(({ words }) => {
      const [group, action, ...further] = words;
      return !lines.some(
        (line) =>
          line.startsWith(`lervo ${group} ${action}`) &&
          further.every((word) => line.split(/[^a-z-]+/u).includes(word)),
      );
    });
    expect(unknown).toEqual([]);
  });

  it("does not restart while the host has a core for it", () => {
    expect(restarted("work list", { load: 10 })).toBe(false);
    expect(restarted("work list", { load: 10.1 })).toBe(true);
  });

  it("does not restart a process twice, and restarts a command that one starts", () => {
    const environment = { [BAND_ENTERED_VARIABLE]: "41" };
    expect(restarted("work list", { environment })).toBe(false);
    expect(restarted("work list", { environment, pid: 42 })).toBe(true);
  });

  it("does not restart a command whose argument names a file the restart would close", () => {
    expect(restarted("workstream update --from /dev/fd/11 --json")).toBe(false);
    expect(restarted("workstream update --from=/dev/fd/11")).toBe(false);
    expect(restarted("workstream update --from /tmp/plan.json --json")).toBe(true);
  });

  it("does not restart what Lervo runs behind a session", () => {
    expect(restarted("work list", { environment: { ...BACKGROUND_MARK } })).toBe(false);
  });

  it("goes on as it is on another platform, and where Node cannot replace its process", () => {
    expect(restarted("work list", { platform: "linux" })).toBe(false);
    expect(restarted("work list", { canReplace: () => false })).toBe(false);
  });
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** An entry that reports itself and its child's priority after it asked for the band on a busy host. */
const ENTRY = (module: string) => `
import { execFileSync } from "node:child_process";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
os.loadavg = () => [1000, 1000, 1000];
syncBuiltinESMExports();
const { enterWaitedCommandBand } = await import(${JSON.stringify(module)});
const args = process.argv.slice(2);
enterWaitedCommandBand(args);
if (args[2] === "--from") {
  const { readFileSync } = await import("node:fs");
  process.stdout.write(readFileSync(args[3], "utf8"));
  process.exit();
}
let input = "";
for await (const chunk of process.stdin) input += chunk;
const priority = (pid) => Number(execFileSync("ps", ["-o", "pri=", "-p", String(pid)], { encoding: "utf8" }));
process.stdout.write(JSON.stringify({ pid: process.pid, args, input, mark: process.env.${BAND_ENTERED_VARIABLE} ?? null, flags: process.execArgv, priority: priority(process.pid) }));
process.exitCode = 7;
`;

/** Writes the entry beside the module, bundled from its source, so a test reads no earlier build. */
async function writtenEntry(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-waited-band-"));
  roots.push(root);
  const entry = resolve(root, "entry.mjs");
  const module = resolve(root, "band.mjs");
  await build({
    entryPoints: [resolve(import.meta.dirname, "../src/waited-command-band.ts")],
    alias: {
      "@lervo/node-work-admission": resolve(
        import.meta.dirname,
        "../../../packages/node-work-admission/src/index.ts",
      ),
    },
    bundle: true,
    format: "esm",
    outfile: module,
    platform: "node",
  });
  await writeFile(entry, ENTRY(module));
  return entry;
}

const canRestart = process.platform === "darwin" && "execve" in process;

it.runIf(canRestart)("keeps the process, its input, its arguments, and its exit code", async () => {
  const entry = await writtenEntry();
  const own = Number(
    execFileSync("ps", ["-o", "pri=", "-p", String(process.pid)], { encoding: "utf8" }),
  );
  const said = async (args: string[]) => {
    const running = promisify(execFile)(process.execPath, ["--title=waited", entry, ...args]);
    running.child.stdin!.end("words");
    const ended = (await running.catch((error: unknown) => error)) as {
      code: number;
      stdout: string;
      stderr: string;
    };
    expect({ code: ended.code, stderr: ended.stderr }).toEqual({ code: 7, stderr: "" });
    return { started: running.child.pid, ...JSON.parse(ended.stdout) } as Record<string, unknown>;
  };
  const waited = await said(["work", "list", "a b"]);
  expect(waited).toMatchObject({
    pid: waited.started,
    args: ["work", "list", "a b"],
    input: "words",
    flags: ["--title=waited"],
    mark: null,
  });
  const other = await said(["knowledge", "lint"]);
  expect(waited.priority).toBeGreaterThan(other.priority as number);
  expect(other.priority).toBeLessThanOrEqual(Math.max(own, 31));
});

it.runIf(canRestart)("reads a file its shell opened for it", async () => {
  const entry = await writtenEntry();
  const command = [process.execPath, entry, "workstream", "update", "--from", "/dev/fd/3"];
  const running = spawn(command[0]!, command.slice(1), {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  (running.stdio[3] as Writable).end("the plan");
  const said = { output: "", error: "" };
  running.stdout!.on("data", (chunk: Buffer) => (said.output += chunk.toString()));
  running.stderr!.on("data", (chunk: Buffer) => (said.error += chunk.toString()));
  await once(running, "close");
  expect(said).toEqual({ output: "the plan", error: "" });
});

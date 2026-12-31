// How the processes that answer hooks start (ADR-1157).
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  startTerminalContextProcess,
  terminalContextProcessCall,
} from "../src/terminal-context-process.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the call that starts a process that answers hooks", () => {
  const node = process.execPath;

  it("puts the server and each lane where an application is on macOS", () => {
    const command = "/usr/sbin/taskpolicy";
    expect(terminalContextProcessCall("/store/runtime-v2.mjs", null, "darwin")).toEqual({
      command,
      args: ["-a", node, "/store/runtime-v2.mjs", "context-server"],
    });
    expect(terminalContextProcessCall("/store/runtime-v2.mjs", 3, "darwin")).toEqual({
      command,
      args: ["-a", node, "/store/runtime-v2.mjs", "context-server", "--lane", "3"],
    });
  });

  it("starts them as they are elsewhere", () => {
    expect(terminalContextProcessCall("/store/runtime-v2.mjs", 2, "linux")).toEqual({
      command: node,
      args: ["/store/runtime-v2.mjs", "context-server", "--lane", "2"],
    });
  });
});

/**
 * A runtime that says what it was started with, starts a child of its own, and waits. It speaks
 * last: a signal sent on its word must find the handler there.
 */
const RUNTIME = `
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
process.on("SIGTERM", () => { child.kill(); process.exit(75); });
process.send({ pid: process.pid, child: child.pid, args: process.argv.slice(2), cwd: process.cwd(), mark: process.env.MARK });
`;

const priorityOf = (pid: number) =>
  Number(execFileSync("ps", ["-o", "pri=", "-p", String(pid)], { encoding: "utf8" }));

it("starts the process itself, with its channel, its store, and its environment", async () => {
  const store = await mkdtemp(resolve(tmpdir(), "lervo-context-process-"));
  roots.push(store);
  const entry = resolve(store, "runtime-v2.mjs");
  await writeFile(entry, RUNTIME);
  const started = startTerminalContextProcess(
    { entry, lane: 2 },
    { store, environment: { ...process.env, MARK: "own" } },
  );
  const [said] = (await once(started, "message")) as [
    { pid: number; child: number; args: string[]; cwd: string; mark: string },
  ];
  try {
    // The same process, so a signal and the exit code reach whoever started it.
    expect(said.pid).toBe(started.pid);
    expect(said.args).toEqual(["context-server", "--lane", "2"]);
    expect(said.cwd.endsWith(store)).toBe(true);
    expect(said.mark).toBe("own");
    if (process.platform === "darwin") {
      expect(priorityOf(said.pid)).toBeGreaterThan(priorityOf(said.child));
    }
  } finally {
    const closed = once(started, "close");
    started.kill("SIGTERM");
    expect(await closed).toEqual([75, null]);
  }
});

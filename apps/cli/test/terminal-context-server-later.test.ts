// ADR-0799 at the server: a `Stop` whose answer waits for its turn judgment frees its slot once
// its hook drained, and the answer follows on the same connection when the judgment is in.
import { EventEmitter } from "node:events";
import { connect } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  terminalContextEnvironment,
  type TerminalContextAnswer,
  type TerminalContextRequest,
} from "../src/terminal-context-request.js";
import {
  startTerminalContextServer,
  type TerminalContextServer,
} from "../src/terminal-context-server.js";
import { serveTerminalContextLane } from "../src/terminal-context-lane.js";
import { parkedTerminalWork, parkTerminalWork } from "../src/terminal-parked-work.js";

const runtimeHash = `sha256:${"a".repeat(64)}`;
const environment = { HOME: "/home/owner" } as NodeJS.ProcessEnv;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function serverWith(
  run: (request: TerminalContextRequest) => Promise<TerminalContextAnswer>,
  runLimitMs = 25_000,
): Promise<{ socketPath: string; server: TerminalContextServer }> {
  const directory = await mkdtemp(resolve(tmpdir(), "lvlater-"));
  const socketPath = resolve(directory, "context.s");
  const server = startTerminalContextServer({
    now: Date.now,
    socketPath,
    runtimeHash,
    environment,
    run,
    runLimitMs: () => runLimitMs,
  });
  await server.ready;
  cleanups.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { socketPath, server };
}

function request(kind: "prompt" | "stop"): string {
  const value: TerminalContextRequest = {
    version: 1,
    kind,
    runtime: runtimeHash,
    cwd: "/work/repository",
    args: ["--provider", "claude", "--contract", "2"],
    environment: terminalContextEnvironment(environment),
    elapsed: 10,
    input: JSON.stringify({ hook_event_name: kind === "stop" ? "Stop" : "UserPromptSubmit" }),
  };
  return JSON.stringify(value);
}

/** Commits `line` and collects what the server writes until it closes the connection. */
function exchange(socketPath: string, line: string): Promise<string> {
  return new Promise((done) => {
    const socket = connect(socketPath);
    let received = "";
    socket.on("error", () => undefined);
    socket.on("connect", () => socket.write(`${line}\nG`));
    socket.on("data", (chunk) => (received += chunk.toString()));
    socket.on("close", () => done(received));
  });
}

function deferred<T>() {
  let settle!: { resolve: (value: T) => void; reject: (error: unknown) => void };
  const promise = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
  return { promise, ...settle };
}

const BLOCK = '{"decision":"block","reason":"Lervo holds this turn."}\n';

/** A `Stop` that drained at once and hands `later`; any other hook answers `{}` at once. */
function stopWithLater(later: Promise<string>) {
  return async (current: TerminalContextRequest): Promise<TerminalContextAnswer> =>
    current.kind === "stop"
      ? { stdout: "", stderr: "", exitCode: 0, later, drain: async () => true }
      : { stdout: "{}\n", stderr: "", exitCode: 0 };
}

it("serves the next hook while a Stop's answer waits for its judgment, then writes it", async () => {
  // On 2026-12-08 judgments of 11.5 to 26 s held all three slots, and Stops fell to in-process.
  const judgment = deferred<string>();
  const { socketPath } = await serverWith(stopWithLater(judgment.promise));
  const stop = exchange(socketPath, request("stop"));
  // The Stop's slot is free: the next prompt is served, not declined as busy.
  const prompt = await exchange(socketPath, request("prompt"));
  expect(JSON.parse(prompt.slice(1))).toMatchObject({ ok: true, stdout: "{}\n" });
  expect(parkedTerminalWork()).toEqual(["turn_judgment"]);
  judgment.resolve(BLOCK);
  const answered = await stop;
  expect(answered.slice(0, 1)).toBe("A");
  expect(JSON.parse(answered.slice(1))).toMatchObject({ ok: true, stdout: BLOCK, exitCode: 0 });
  await Promise.resolve();
  expect(parkedTerminalWork()).toEqual([]);
});

it("finishes only once an answer that waits for its judgment went out", async () => {
  const judgment = deferred<string>();
  const { socketPath, server } = await serverWith(stopWithLater(judgment.promise));
  const stop = exchange(socketPath, request("stop"));
  // The slot drained and freed before the judgment is in.
  await expect.poll(() => server.busy()).toBe(false);
  await expect.poll(() => parkedTerminalWork()).toEqual(["turn_judgment"]);
  let finished = false;
  const finishing = server.finish().then(() => (finished = true));
  await new Promise((done) => setTimeout(done, 30));
  expect(finished).toBe(false);
  judgment.resolve("{}\n");
  await finishing;
  expect(JSON.parse((await stop).slice(1))).toMatchObject({ stdout: "{}\n" });
});

it("closes without an answer at the run limit, which the launcher reads as an empty answer", async () => {
  // The judgment's pending entry stays unchecked, and the resident judges it (rule_71ba2fb3).
  const { socketPath } = await serverWith(stopWithLater(new Promise(() => undefined)), 60);
  expect(await exchange(socketPath, request("stop"))).toBe("A");
  expect(parkedTerminalWork()).toEqual([]);
});

it("lets a lane finish only once its parked work ended", async () => {
  const channel = Object.assign(new EventEmitter(), {
    send: (_message: unknown, callback: (error: Error | null) => void) => callback(null),
  });
  const lane = serveTerminalContextLane({
    channel,
    runner: { run: async () => ({ stdout: "{}\n", stderr: "", exitCode: 0 }), now: Date.now },
    onFinish: () => undefined,
  });
  const judgment = deferred<void>();
  parkTerminalWork(judgment.promise, "turn_judgment");
  let finished = false;
  const finishing = lane.finish().then(() => (finished = true));
  await new Promise((done) => setTimeout(done, 30));
  expect(finished).toBe(false);
  judgment.resolve();
  await finishing;
});

it("answers with nothing when the waiting answer fails", async () => {
  const failed = Promise.reject(new Error("store"));
  failed.catch(() => undefined);
  const { socketPath } = await serverWith(stopWithLater(failed));
  expect(JSON.parse((await exchange(socketPath, request("stop"))).slice(1))).toMatchObject({
    ok: true,
    stdout: "",
  });
});

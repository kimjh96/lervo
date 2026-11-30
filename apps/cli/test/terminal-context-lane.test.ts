import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import { serveTerminalContextLane } from "../src/terminal-context-lane.js";
import { startTerminalContextLanes } from "../src/terminal-context-lanes.js";
import {
  terminalContextEnvironment,
  type TerminalContextAnswer,
  type TerminalContextRequest,
} from "../src/terminal-context-request.js";
import { startTerminalContextServer } from "../src/terminal-context-server.js";

const runtimeHash = `sha256:${"a".repeat(64)}`;
const environment = { HOME: "/home/owner" } as NodeJS.ProcessEnv;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function request(patch: Partial<TerminalContextRequest> = {}): TerminalContextRequest {
  return {
    version: 1,
    kind: "prompt",
    runtime: runtimeHash,
    cwd: "/work/repository",
    args: ["--provider", "claude", "--contract", "2"],
    environment: terminalContextEnvironment(environment),
    elapsed: 40,
    input: '{"hook_event_name":"UserPromptSubmit","prompt":"private"}',
    ...patch,
  };
}

/** Sends a request, commits once the server accepts it, and collects what the server writes. */
function exchange(socketPath: string, line: string, onAccepted?: () => void) {
  return new Promise<string>((done) => {
    const socket = connect(socketPath);
    let received = "";
    socket.on("error", () => undefined);
    socket.on("connect", () => socket.write(`${line}\n`));
    socket.on("data", (chunk) => {
      received += chunk.toString();
      if (received === "A") {
        onAccepted?.();
        socket.write("G");
      }
    });
    socket.on("close", () => done(received));
  });
}

async function directory() {
  // Short: a Unix socket path holds about a hundred bytes.
  const created = await mkdtemp(resolve(tmpdir(), "lvlane-"));
  cleanups.push(() => rm(created, { recursive: true, force: true }));
  return created;
}

/**
 * A lane process speaking the lane protocol: it answers `A`, waits for `G`, and answers once the
 * test's release file for its request exists, so a test can hold a lane busy.
 */
const LANE = `
import { existsSync } from "node:fs";
const lane = process.argv[2];
process.on("message", (message, socket) => {
  if (message.type === "finish") process.exit(0);
  socket.write("A");
  socket.once("data", () => {
    process.send({ type: "served", kind: message.request.kind });
    const answer = () => {
      if (message.request.cwd !== "/hold" || existsSync(process.argv[3])) {
        socket.end(JSON.stringify({ ok: true, stdout: "lane " + lane + "\\n", stderr: "", exitCode: 0, launches: [] }) + "\\n");
        process.send({ type: "idle" });
      } else setTimeout(answer, 10);
    };
    answer();
  });
  socket.resume();
});
process.send({ type: "ready" });
`;

it("starts a second lane process on the first overflow, then serves hooks at once", async () => {
  const root = await directory();
  await writeFile(resolve(root, "lane.mjs"), LANE);
  const release = resolve(root, "release");
  const served: [number, unknown][] = [];
  const readied = new Map<number, () => void>();
  const readiness = [1, 2].map((lane) => new Promise<void>((done) => readied.set(lane, done)));
  const starts: number[] = [];
  const lanes = startTerminalContextLanes({
    count: 2,
    start: (lane) =>
      spawn(process.execPath, [resolve(root, "lane.mjs"), String(lane), release], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
    onStart: (lane) => starts.push(lane),
    onMessage: (lane, message) => {
      if (message.type === "ready") readied.get(lane)?.();
      if (message.type === "served") served.push([lane, message.kind]);
    },
  });
  const declined: string[] = [];
  const socketPath = resolve(root, "context.s");
  const server = startTerminalContextServer({
    socketPath,
    runtimeHash,
    environment,
    lanes,
    onOutcome: (outcome) => declined.push(outcome),
  });
  cleanups.push(async () => {
    await writeFile(release, "");
    await server.finish();
  });
  await server.ready;
  await readiness[0];
  expect(starts).toEqual([1]);
  const hold = (patch: Partial<TerminalContextRequest> = {}) => {
    let accepted!: () => void;
    const acceptance = new Promise<void>((done) => (accepted = done));
    const answer = exchange(
      socketPath,
      JSON.stringify(request({ cwd: "/hold", ...patch })),
      accepted,
    );
    return { acceptance, answer };
  };
  // A long Stop holds the only lane running.
  const first = hold({ kind: "stop", input: '{"hook_event_name":"Stop"}' });
  await first.acceptance;
  // Another session's hook is declined, with nothing run for it, and starts the second lane.
  expect(await exchange(socketPath, JSON.stringify(request()))).toBe('{"declined":"busy"}\n');
  expect(starts).toEqual([1, 2]);
  await readiness[1];
  // The second lane now takes a hook while the Stop still holds the first.
  const second = hold();
  await second.acceptance;
  expect(server.busy()).toBe(true);
  // Both lanes busy and no third lane allowed: declined again.
  expect(await exchange(socketPath, JSON.stringify(request()))).toBe('{"declined":"busy"}\n');
  expect(declined).toEqual(["busy", "busy"]);
  expect(starts).toEqual([1, 2]);
  await writeFile(release, "");
  const answers = (await Promise.all([first.answer, second.answer])).map(
    (received) => JSON.parse(received.slice(1)).stdout,
  );
  expect(answers).toEqual(["lane 1\n", "lane 2\n"]);
  await new Promise<void>((done) => {
    const wait = () => (server.busy() ? setTimeout(wait, 5) : done());
    wait();
  });
  // Free again: the first lane takes the next hook, with the bytes it sent along with its request.
  expect(JSON.parse((await exchange(socketPath, JSON.stringify(request()))).slice(1)).stdout).toBe(
    "lane 1\n",
  );
  expect(served.map(([lane]) => lane).sort()).toEqual([1, 1, 2]);
});

/** A channel stand-in for the lane's side of IPC. */
function channel() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  return {
    sent,
    deliver: (message: unknown, socket?: Socket) => emitter.emit("message", message, socket),
    channel: {
      send: (message: unknown) => void sent.push(message),
      on: (event: "message", listener: (message: unknown, socket?: unknown) => void) =>
        void emitter.on(event, listener),
    },
  };
}

/** A connected pair: the client end and the end the server would hand a lane. */
async function connectedPair() {
  const root = await directory();
  const path = resolve(root, "pair.s");
  let accepted!: (socket: Socket) => void;
  const serverEnd = new Promise<Socket>((done) => (accepted = done));
  const listener = createServer((socket) => accepted(socket));
  await new Promise<void>((done) => listener.listen(path, done));
  cleanups.push(() => new Promise((done) => listener.close(() => done())));
  const client = connect(path);
  await new Promise<void>((done) => client.once("connect", done));
  cleanups.push(async () => void client.destroy());
  return { client, server: await serverEnd };
}

it("runs a handed request once its client commits, and tells the server when it is idle", async () => {
  const lane = channel();
  let finish!: (answer: TerminalContextAnswer) => void;
  const ran: TerminalContextRequest[] = [];
  let asked = 0;
  const served = serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      run: async (handed) => {
        ran.push(handed);
        return new Promise<TerminalContextAnswer>((done) => (finish = done));
      },
    },
    onFinish: () => (asked += 1),
  });
  expect(lane.sent).toEqual([{ type: "ready" }]);
  const { client, server } = await connectedPair();
  let received = "";
  client.on("data", (chunk) => (received += chunk));
  const closed = new Promise<void>((done) => client.once("close", done));
  // The request and its commit can arrive together: the server hands over the bytes it read.
  lane.deliver(
    { type: "request", request: request(), rest: Buffer.from("G").toString("base64") },
    server,
  );
  await new Promise<void>((done) => {
    const wait = () => (ran.length > 0 ? done() : setTimeout(wait, 5));
    wait();
  });
  expect(served.busy()).toBe(true);
  let finished = false;
  const finishing = served.finish().then(() => (finished = true));
  finish({ stdout: "{}\n", stderr: "", exitCode: 0, overran: false });
  await closed;
  await finishing;
  expect(finished).toBe(true);
  expect(received.slice(0, 1)).toBe("A");
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "{}\n" });
  expect(served.busy()).toBe(false);
  expect(lane.sent.slice(1).map((message) => (message as { type: string }).type)).toEqual([
    "served",
    "answered",
    "idle",
  ]);
  lane.deliver({ type: "finish" });
  expect(asked).toBe(1);
});

it("frees the lane when a handed client leaves before committing, running nothing", async () => {
  const lane = channel();
  const ran: TerminalContextRequest[] = [];
  serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      run: async (handed) => (
        ran.push(handed),
        { stdout: "", stderr: "", exitCode: 0, overran: false }
      ),
    },
    onFinish: () => undefined,
  });
  const { client, server } = await connectedPair();
  client.on("data", () => client.destroy());
  lane.deliver({ type: "request", request: request(), rest: "" }, server);
  await new Promise<void>((done) => {
    const wait = () =>
      lane.sent.some((message) => (message as { type: string }).type === "idle")
        ? done()
        : setTimeout(wait, 5);
    wait();
  });
  expect(ran).toEqual([]);
});

it("does not report a lane idle that overran, since it exits next", async () => {
  const lane = channel();
  const overruns: number[] = [];
  serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      run: async () => ({ stdout: "{}\n", stderr: "", exitCode: 0, overran: true }),
      onOverrun: () => overruns.push(1),
    },
    onFinish: () => undefined,
  });
  const { client, server } = await connectedPair();
  const closed = new Promise<void>((done) => client.once("close", done));
  client.resume();
  lane.deliver(
    { type: "request", request: request(), rest: Buffer.from("G").toString("base64") },
    server,
  );
  await closed;
  await new Promise<void>((done) => {
    const wait = () => (overruns.length > 0 ? done() : setTimeout(wait, 5));
    wait();
  });
  expect(lane.sent.map((message) => (message as { type: string }).type)).toEqual([
    "ready",
    "served",
    "answered",
  ]);
});

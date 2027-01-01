import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import {
  serveTerminalContextLane,
  type TerminalContextLaneChannel,
} from "../src/terminal-context-lane.js";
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
 * A lane process speaking the lane protocol: it says it received a passed connection, answers `A`
 * once the server released its copy, waits for `G`, and answers once the test's release file for
 * its request exists, so a test can hold a lane busy.
 */
const LANE = `
import { existsSync } from "node:fs";
const lane = process.argv[2];
let passed;
process.on("message", (message, socket) => {
  if (message.type === "finish") process.exit(0);
  if (message.type === "request") {
    passed = { message, socket };
    return process.send({ type: "received", id: message.id });
  }
  if (message.type !== "released" || message.id !== passed.message.id) return;
  const { message: handed, socket: connection } = passed;
  connection.write("A");
  connection.once("data", () => {
    process.send({ type: "served", kind: handed.request.kind });
    const answer = () => {
      if (handed.request.cwd !== "/hold" || existsSync(process.argv[3])) {
        connection.end(JSON.stringify({ ok: true, stdout: "lane " + lane + "\\n", stderr: "", exitCode: 0, launches: [] }) + "\\n");
        process.send({ type: "idle" });
      } else setTimeout(answer, 10);
    };
    answer();
  });
  connection.resume();
});
// The test says when the lane has loaded.
const load = () =>
  existsSync(process.argv[4]) ? process.send({ type: "ready" }) : setTimeout(load, 10);
load();
`;

it("serves one hook itself, and starts a lane process for the hooks that overflow", async () => {
  const root = await directory();
  await writeFile(resolve(root, "lane.mjs"), LANE);
  const release = resolve(root, "release");
  const loaded = resolve(root, "loaded");
  const served: [number, unknown][] = [];
  let lanesReady!: () => void;
  const readiness = new Promise<void>((done) => (lanesReady = done));
  const starts: number[] = [];
  const releases: number[] = [];
  const lanes = startTerminalContextLanes({
    count: 1,
    start: (lane) =>
      spawn(process.execPath, [resolve(root, "lane.mjs"), String(lane), release, loaded], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
    onStart: (lane) => starts.push(lane),
    onRelease: (_lane, bytesRead) => releases.push(bytesRead),
    onMessage: (lane, message) => {
      if (message.type === "ready") lanesReady();
      if (message.type === "served") served.push([lane, message.kind]);
    },
  });
  const declined: string[] = [];
  const socketPath = resolve(root, "context.s");
  let releaseOwn!: () => void;
  const ownRelease = new Promise<void>((done) => (releaseOwn = done));
  const server = startTerminalContextServer({
    now: Date.now,
    socketPath,
    runtimeHash,
    environment,
    lanes,
    // The server's own hook holds it until the test lets go.
    run: async (handed) => {
      if (handed.cwd === "/hold") await ownRelease;
      return { stdout: "server\n", stderr: "", exitCode: 0 };
    },
    onOutcome: (outcome, handed) => {
      if (outcome === "served") served.push([1, handed?.kind]);
      else declined.push(outcome);
    },
  });
  cleanups.push(async () => {
    releaseOwn();
    await writeFile(release, "");
    await server.finish();
  });
  await server.ready;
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
  // A long Stop holds the server itself. No lane runs yet.
  const first = hold({ kind: "stop", input: '{"hook_event_name":"Stop"}' });
  await first.acceptance;
  expect(starts).toEqual([]);
  // Another session's Stop starts a lane. The lane has not loaded once the Stop's wait is over, so
  // it is declined with nothing run for it.
  const overflowing = JSON.stringify(
    request({ kind: "stop", input: '{"hook_event_name":"Stop"}' }),
  );
  expect(await exchange(socketPath, overflowing)).toBe('{"declined":"busy"}\n');
  expect(starts).toEqual([2]);
  await writeFile(loaded, "");
  await readiness;
  // The lane now takes a hook while the Stop still holds the server.
  const second = hold();
  await second.acceptance;
  // The server and its only lane are busy: declined again.
  expect(await exchange(socketPath, overflowing)).toBe('{"declined":"busy"}\n');
  expect(declined).toEqual(["busy", "busy"]);
  expect(starts).toEqual([2]);
  releaseOwn();
  await writeFile(release, "");
  const answers = (await Promise.all([first.answer, second.answer])).map(
    (received) => JSON.parse(received.slice(1)).stdout,
  );
  expect(answers).toEqual(["server\n", "lane 2\n"]);
  await new Promise<void>((done) => {
    const wait = () => (server.busy() || lanes.busy() ? setTimeout(wait, 5) : done());
    wait();
  });
  // Free again: the server takes the next hook itself, before its lane.
  expect(JSON.parse((await exchange(socketPath, JSON.stringify(request()))).slice(1)).stdout).toBe(
    "server\n",
  );
  expect(served).toEqual([
    [1, "stop"],
    [2, "prompt"],
    [1, "prompt"],
  ]);
  // The server let go of the passed connection before the lane answered `A`, so it read nothing
  // of what the client sent after that.
  expect(releases).toEqual([0]);
});

/**
 * A channel stand-in for the lane's side of IPC. Closed, it answers a send as Node does: the
 * callback gets the error, and without one the channel emits `error`.
 */
function channel() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  let open = true;
  let withoutCallback = 0;
  return {
    sent,
    withoutCallback: () => withoutCallback,
    deliver: (message: unknown, socket?: Socket) => emitter.emit("message", message, socket),
    /** Passes a connection as the server does, and releases it once the lane says it holds it. */
    pass(passedRequest: TerminalContextRequest, socket: Socket, rest = "", id = 1) {
      emitter.emit("message", { type: "request", id, request: passedRequest, rest }, socket);
      expect(sent.at(-1)).toEqual({ type: "received", id });
      emitter.emit("message", { type: "released", id, rest: "" });
    },
    close() {
      open = false;
      emitter.emit("disconnect");
    },
    channel: {
      send(message: unknown, callback?: (error: Error | null) => void) {
        if (callback === undefined) withoutCallback += 1;
        if (open) {
          sent.push(message);
          callback?.(null);
          return true;
        }
        const error = new Error("Channel closed");
        queueMicrotask(() =>
          callback === undefined ? emitter.emit("error", error) : callback(error),
        );
        return false;
      },
      on: (event: string, listener: (...values: never[]) => void) =>
        void emitter.on(event, listener as (...values: unknown[]) => void),
    } as TerminalContextLaneChannel,
  };
}

const types = (sent: readonly unknown[]) =>
  sent.map((message) => (message as { type: string }).type);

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
      now: Date.now,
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
  // The lane says it holds the connection, and answers nothing before the server let go of its copy.
  lane.deliver({ type: "request", id: 4, request: request(), rest: "" }, server);
  expect(lane.sent).toEqual([{ type: "ready" }, { type: "received", id: 4 }]);
  await new Promise((done) => setTimeout(done, 30));
  expect(received).toBe("");
  // A release that names another connection is not this one's.
  lane.deliver({ type: "released", id: 3, rest: "" });
  await new Promise((done) => setTimeout(done, 30));
  expect(received).toBe("");
  expect(ran).toEqual([]);
  // A commit the server read before it let go arrives with the release, and counts.
  lane.deliver({ type: "released", id: 4, rest: Buffer.from("G").toString("base64") });
  await new Promise<void>((done) => {
    const wait = () => (ran.length > 0 ? done() : setTimeout(wait, 5));
    wait();
  });
  expect(served.busy()).toBe(true);
  let finished = false;
  const finishing = served.finish().then(() => (finished = true));
  finish({ stdout: "{}\n", stderr: "", exitCode: 0 });
  await closed;
  await finishing;
  expect(finished).toBe(true);
  expect(received.slice(0, 1)).toBe("A");
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "{}\n" });
  expect(served.busy()).toBe(false);
  expect(types(lane.sent)).toEqual(["ready", "received", "served", "timed", "idle"]);
  // Every send carried a callback: without one, a closed channel would end the lane's process.
  expect(lane.withoutCallback()).toBe(0);
  lane.deliver({ type: "finish" });
  expect(asked).toBe(1);
});

it("answers what it holds when a busy decline asks, at each step of a request (ADR-0816)", async () => {
  const lane = channel();
  let finish!: (answer: TerminalContextAnswer) => void;
  let drain!: (drained: boolean) => void;
  let ran = 0;
  serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      run: () => {
        ran += 1;
        return new Promise<TerminalContextAnswer>((done) => (finish = done));
      },
      now: Date.now,
    },
    onFinish: () => undefined,
  });
  let query = 0;
  const ask = () => {
    query += 1;
    lane.deliver({ type: "holding", query });
    return lane.sent.at(-1);
  };
  const until = (met: () => boolean) =>
    new Promise<void>((done) => {
      const wait = () => (met() ? done() : setTimeout(wait, 5));
      wait();
    });
  expect(ask()).toEqual({ type: "holding", query: 1, report: null });
  const { client, server } = await connectedPair();
  let received = "";
  client.on("data", (chunk) => (received += chunk));
  lane.deliver({ type: "request", id: 4, request: request(), rest: "" }, server);
  // The server has not released its copy: nothing runs here yet.
  expect(ask()).toEqual({ type: "holding", query: 2, report: { phase: "handoff", work: [] } });
  lane.deliver({ type: "released", id: 4, rest: "" });
  await until(() => received === "A");
  expect(ask()).toEqual({ type: "holding", query: 3, report: { phase: "commit_wait", work: [] } });
  client.write("G");
  await until(() => ran === 1);
  expect(ask()).toEqual({ type: "holding", query: 4, report: { phase: "hook", work: ["hook"] } });
  let afterDrain!: (ended: boolean) => void;
  let afterDrainRan = false;
  finish({
    stdout: "{}\n",
    stderr: "",
    exitCode: 0,
    running: () => ["prompt_memory", "claim_record"],
    drain: () => new Promise<boolean>((settle) => (drain = settle)),
    afterDrain: () => {
      afterDrainRan = true;
      return new Promise<boolean>((ended) => (afterDrain = ended));
    },
  });
  await until(() => received.length > 1);
  expect(ask()).toEqual({
    type: "holding",
    query: 5,
    report: { phase: "records", work: ["claim_record", "prompt_memory"] },
  });
  drain(true);
  await until(() => afterDrainRan);
  // The work after the drain, such as a prompt's cached base, holds the slot on its own.
  expect(ask()).toEqual({ type: "holding", query: 6, report: { phase: "after_drain", work: [] } });
  afterDrain(true);
  await until(() => types(lane.sent).includes("idle"));
  expect(ask()).toEqual({ type: "holding", query: 7, report: null });
});

it("frees the lane when a handed client leaves before committing, running nothing", async () => {
  const lane = channel();
  const ran: TerminalContextRequest[] = [];
  serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      now: Date.now,
      run: async (handed) => (ran.push(handed), { stdout: "", stderr: "", exitCode: 0 }),
    },
    onFinish: () => undefined,
  });
  const { client, server } = await connectedPair();
  client.on("data", () => client.destroy());
  lane.pass(request(), server);
  await new Promise<void>((done) => {
    const wait = () =>
      lane.sent.some((message) => (message as { type: string }).type === "idle")
        ? done()
        : setTimeout(wait, 5);
    wait();
  });
  expect(ran).toEqual([]);
});

it.each([
  {
    left: "records it did not drain",
    answer: { drain: async (): Promise<boolean> => false },
    report: { phase: "records", work: ["claim_record", "prompt_memory"] },
  },
  {
    left: "work after the drain that did not end, which has no name",
    answer: {
      drain: async (): Promise<boolean> => true,
      afterDrain: async (): Promise<boolean> => false,
    },
    report: { phase: "after_drain", work: null },
  },
])(
  "does not report a lane idle that left $left, and says what it holds until it exits (ADR-0816)",
  async ({ answer, report }) => {
    const lane = channel();
    const overruns: number[] = [];
    serveTerminalContextLane({
      channel: lane.channel,
      runner: {
        now: Date.now,
        run: async () => ({
          stdout: "{}\n",
          stderr: "",
          exitCode: 0,
          running: () => ["prompt_memory", "claim_record"],
          ...answer,
        }),
        onOverrun: () => overruns.push(1),
      },
      onFinish: () => undefined,
    });
    const { client, server } = await connectedPair();
    const closed = new Promise<void>((done) => client.once("close", done));
    client.resume();
    lane.pass(request(), server, Buffer.from("G").toString("base64"));
    await closed;
    await new Promise<void>((done) => {
      const wait = () => (overruns.length > 0 ? done() : setTimeout(wait, 5));
      wait();
    });
    expect(types(lane.sent)).toEqual(["ready", "received", "served", "timed"]);
    // The server still counts the lane busy: a busy decline in its exit window must not read free.
    lane.deliver({ type: "holding", query: 1 });
    expect(lane.sent.at(-1)).toEqual({ type: "holding", query: 1, report });
  },
);

/** A real IPC channel to a stand-in server process, which the test ends as an overrun ends one. */
function serverProcess() {
  const child = spawn(
    process.execPath,
    ["-e", "process.on('message', () => {}); setInterval(() => {}, 1000);"],
    {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  cleanups.push(async () => void child.kill("SIGKILL"));
  return {
    channel: child as unknown as TerminalContextLaneChannel,
    deliver: (message: unknown, socket?: Socket) => child.emit("message", message, socket),
    /** Ends the server and waits until this side's channel is closed. */
    exit: () =>
      new Promise<void>((done) => {
        child.once("disconnect", done);
        child.kill("SIGKILL");
      }),
  };
}

it("finishes the hook it holds, and its records, after its server exited", async () => {
  const server = serverProcess();
  let recorded!: () => void;
  const records = new Promise<boolean>((done) => (recorded = () => done(true)));
  let wrote = false;
  const lane = serveTerminalContextLane({
    channel: server.channel,
    runner: {
      now: Date.now,
      // Answered before its records, which continue while the lane stays busy (ADR-0636).
      run: async () => ({
        stdout: "{}\n",
        stderr: "",
        exitCode: 0,
        drain: async () => (wrote = await records),
      }),
    },
    onFinish: () => undefined,
  });
  const { client, server: passed } = await connectedPair();
  let received = "";
  client.on("data", (chunk) => {
    received += chunk;
    if (received === "A") client.write("G");
  });
  const closed = new Promise<void>((done) => client.once("close", done));
  server.deliver({ type: "request", id: 1, request: request(), rest: "" }, passed);
  server.deliver({ type: "released", id: 1, rest: "" });
  await closed;
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "{}\n" });
  // The server's own hook left work running and it exited while this lane still records its hook.
  await server.exit();
  expect(lane.busy()).toBe(true);
  recorded();
  // Telling a server that is gone must not end the lane: the records are written, and it drains.
  await lane.finish();
  await new Promise((done) => setTimeout(done, 30));
  expect(wrote).toBe(true);
  expect(lane.busy()).toBe(false);
});

it("serves a client that commits after the server exited, once it answered `A`", async () => {
  const server = serverProcess();
  const ran: TerminalContextRequest[] = [];
  const lane = serveTerminalContextLane({
    channel: server.channel,
    runner: {
      now: Date.now,
      run: async (handed) => (ran.push(handed), { stdout: "{}\n", stderr: "", exitCode: 0 }),
    },
    onFinish: () => undefined,
  });
  const { client, server: passed } = await connectedPair();
  let received = "";
  client.on("data", (chunk) => (received += chunk));
  const closed = new Promise<void>((done) => client.once("close", done));
  server.deliver({ type: "request", id: 1, request: request(), rest: "" }, passed);
  server.deliver({ type: "released", id: 1, rest: "" });
  await vi.waitFor(() => expect(received).toBe("A"));
  // The server exits, as after its own overrun, and the client commits 110 ms later. The lane
  // reports `served` into a closed channel.
  await server.exit();
  await new Promise((done) => setTimeout(done, 110));
  client.write("G");
  await closed;
  expect(JSON.parse(received.slice(1))).toMatchObject({ ok: true, stdout: "{}\n" });
  expect(ran).toHaveLength(1);
  await lane.finish();
  expect(lane.busy()).toBe(false);
});

it("drops a connection it was still waiting to be released when its server exited", async () => {
  const server = serverProcess();
  const ran: TerminalContextRequest[] = [];
  const lane = serveTerminalContextLane({
    channel: server.channel,
    runner: {
      now: Date.now,
      run: async (handed) => (ran.push(handed), { stdout: "{}\n", stderr: "", exitCode: 0 }),
    },
    onFinish: () => undefined,
  });
  const { client, server: passed } = await connectedPair();
  let received = "";
  client.on("data", (chunk) => (received += chunk));
  const closed = new Promise<void>((done) => client.once("close", done));
  // The server passed the connection and exited after its own overrun before it released it.
  server.deliver({ type: "request", id: 1, request: request(), rest: "" }, passed);
  expect(lane.busy()).toBe(true);
  await server.exit();
  // The lane answered no `A`, so the client has not committed: it sees the close and falls back.
  await closed;
  expect(received).toBe("");
  expect(ran).toEqual([]);
  await lane.finish();
  expect(lane.busy()).toBe(false);
});

it("drops a connection the server cancelled, without a word, and serves the next one", async () => {
  const lane = channel();
  const ran: TerminalContextRequest[] = [];
  const served = serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      now: Date.now,
      run: async (handed) => (ran.push(handed), { stdout: "{}\n", stderr: "", exitCode: 0 }),
    },
    onFinish: () => undefined,
  });
  const first = await connectedPair();
  lane.deliver({ type: "request", id: 1, request: request(), rest: "" }, first.server);
  expect(served.busy()).toBe(true);
  // The client left before the lane held the connection: the server gave it up and says so.
  lane.deliver({ type: "cancel", id: 1 });
  expect(first.server.destroyed).toBe(true);
  expect(served.busy()).toBe(false);
  // The server freed the lane itself, so an `idle` here could free it under its next request.
  expect(types(lane.sent)).toEqual(["ready", "received"]);
  // A late release for the cancelled connection starts nothing.
  lane.deliver({ type: "released", id: 1, rest: "" });
  const second = await connectedPair();
  const closed = new Promise<void>((done) => second.client.once("close", done));
  second.client.resume();
  lane.pass(request(), second.server, Buffer.from("G").toString("base64"), 2);
  await closed;
  expect(ran).toHaveLength(1);
});

/** A channel that writes each message only when the test says so, as a busy server's would. */
function heldChannel() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  const unwritten: (() => void)[] = [];
  return {
    sent,
    writeAll: () => {
      for (const write of unwritten.splice(0)) write();
    },
    pass(passedRequest: TerminalContextRequest, socket: Socket) {
      emitter.emit("message", { type: "request", id: 1, request: passedRequest, rest: "" }, socket);
      emitter.emit("message", {
        type: "released",
        id: 1,
        rest: Buffer.from("G").toString("base64"),
      });
    },
    channel: {
      send(message: unknown, callback?: (error: Error | null) => void) {
        sent.push(message);
        unwritten.push(() => callback?.(null));
        return true;
      },
      on: (event: string, listener: (...values: never[]) => void) =>
        void emitter.on(event, listener as (...values: unknown[]) => void),
    } as TerminalContextLaneChannel,
  };
}

it("takes no hook between giving one up at its run limit and its exit, even if it settles late", async () => {
  const lane = heldChannel();
  let exitedBusy: boolean | null = null;
  let settle!: (answer: TerminalContextAnswer) => void;
  let runs = 0;
  const served = serveTerminalContextLane({
    channel: lane.channel,
    runner: {
      now: Date.now,
      run: () => {
        runs += 1;
        return new Promise<TerminalContextAnswer>((done) => (settle = done));
      },
      runLimitMs: () => 50,
      onOverrun: () => (exitedBusy = served.busy()),
    },
    onFinish: () => undefined,
  });
  const first = await connectedPair();
  first.client.resume();
  lane.pass(request({ startedAt: Date.now() }), first.server);
  await vi.waitFor(() => expect(types(lane.sent)).toContain("timed"));
  // The given-up hook settles while the channel still holds its time, before the lane exits.
  settle({ stdout: "late", stderr: "", exitCode: 0 });
  await new Promise((done) => setTimeout(done, 20));
  // No `idle`: the server must not hand a process about to exit its next hook.
  expect(types(lane.sent)).toEqual(["ready", "received", "served", "timed"]);
  // A hook handed anyway is closed before `A`, so its client falls back.
  const second = await connectedPair();
  let secondGot = "";
  second.client.on("data", (chunk) => (secondGot += chunk.toString()));
  const secondClosed = new Promise<void>((done) => second.client.once("close", done));
  lane.pass(request({ startedAt: Date.now() }), second.server);
  await secondClosed;
  expect(secondGot).toBe("");
  expect(runs).toBe(1);
  lane.writeAll();
  await vi.waitFor(() => expect(exitedBusy).not.toBeNull());
  expect(exitedBusy).toBe(false);
});

it("exits at an overrun only once the given-up hook's time is written, or after a bounded wait", async () => {
  for (const written of [true, false]) {
    const lane = heldChannel();
    let overrunAt: number | null = null;
    serveTerminalContextLane({
      channel: lane.channel,
      runner: {
        now: Date.now,
        run: () => new Promise<TerminalContextAnswer>(() => undefined),
        runLimitMs: () => 50,
        onOverrun: () => (overrunAt = Date.now()),
      },
      onFinish: () => undefined,
    });
    const { client, server } = await connectedPair();
    client.resume();
    const passedAt = Date.now();
    lane.pass(request({ startedAt: Date.now() }), server);
    // The lane gave up on the hook and sent its time, which the channel has not written yet.
    await vi.waitFor(() => expect(types(lane.sent)).toContain("timed"));
    await new Promise((done) => setTimeout(done, 50));
    expect(overrunAt).toBeNull();
    if (written) {
      lane.writeAll();
      await vi.waitFor(() => expect(overrunAt).not.toBeNull());
      expect(overrunAt! - passedAt).toBeLessThan(1_000);
    } else {
      // A channel that takes nothing keeps the lane from exiting for at most a second.
      await vi.waitFor(() => expect(overrunAt).not.toBeNull(), { timeout: 3_000 });
      expect(overrunAt! - passedAt).toBeGreaterThanOrEqual(1_000);
    }
    expect(lane.sent).toContainEqual(expect.objectContaining({ type: "timed", kind: "prompt" }));
  }
}, 10_000);

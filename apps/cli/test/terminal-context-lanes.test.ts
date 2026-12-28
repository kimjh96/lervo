import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import {
  TERMINAL_CONTEXT_OVERRUN_EXIT_CODE,
  type TerminalContextRequest,
} from "../src/terminal-context-request.js";
import { startTerminalContextLanes } from "../src/terminal-context-lanes.js";

afterEach(() => {
  vi.useRealTimers();
});

const request = { kind: "prompt" } as TerminalContextRequest;
const OVERRUN = TERMINAL_CONTEXT_OVERRUN_EXIT_CODE;

/** Lane process stand-ins: each records what it was sent and exits when told to. */
function fakeLanes() {
  type Lane = ChildProcess & { sent: unknown[]; exit: (code?: number) => void };
  const started: Lane[] = [];
  const start = vi.fn((_number: number) => {
    const child = new EventEmitter() as Lane;
    Object.assign(child, {
      sent: [],
      connected: true,
      exitCode: null,
      // As `ChildProcess.send`: the callback is the last argument, after a handle and options.
      send: (message: unknown, ...rest: unknown[]) => {
        child.sent.push(message);
        const callback = rest.at(-1);
        if (typeof callback === "function") (callback as (error: null) => void)(null);
        return true;
      },
      exit: (code = 0) => {
        Object.assign(child, { connected: false, exitCode: code });
        child.emit("close", code);
      },
    });
    started.push(child);
    return child;
  });
  return { start, started };
}

const sockets: Socket[] = [];
const pairs: (() => Promise<void>)[] = [];
function socket() {
  const created = new Socket();
  sockets.push(created);
  return created;
}
afterEach(async () => {
  for (const each of sockets.splice(0)) each.destroy();
  await Promise.all(pairs.splice(0).map((close) => close()));
});

const ready = (child: ChildProcess) => child.emit("message", { type: "ready" });
const hand = (lanes: ReturnType<typeof startTerminalContextLanes>) =>
  lanes.hand(socket(), request, Buffer.alloc(0));

it("runs no lane until a hook overflows, then starts one lane at a time", () => {
  const { start, started } = fakeLanes();
  const messages: unknown[] = [];
  const starts: number[] = [];
  const lanes = startTerminalContextLanes({
    start,
    onMessage: (lane, message) => messages.push([lane, message]),
    onStart: (lane) => starts.push(lane),
  });
  expect(starts).toEqual([]);
  // The first overflow is not handed on, and starts lane 2 for the hooks after it.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([2]);
  // While that lane loads, a burst starts no other process.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([2]);
  ready(started[0]!);
  expect(lanes.busy()).toBe(false);
  expect(lanes.hand(socket(), request, Buffer.from("G"))).toBe(true);
  expect(started[0]!.sent).toEqual([{ type: "request", id: 1, request, rest: "Rw==" }]);
  expect(lanes.busy()).toBe(true);
  // Lane 2 busy: the next overflow starts lane 3, and no hook starts another after it.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([2, 3]);
  ready(started[1]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([2, 3]);
  // Both drained: the lower lane takes the next one.
  started[1]!.emit("message", { type: "idle" });
  started[0]!.emit("message", { type: "idle" });
  expect(hand(lanes)).toBe(true);
  expect(started[0]!.sent).toHaveLength(2);
  // Stats messages reach the server; anything malformed does not.
  started[1]!.emit("message", { type: "served", kind: "stop", launcher: "host" });
  started[1]!.emit("message", { type: "timed", kind: "stop", milliseconds: 40 });
  started[1]!.emit("message", { type: "timed", kind: "tool", milliseconds: null });
  started[1]!.emit("message", {
    type: "timed",
    kind: "tool",
    milliseconds: 60,
    clientMilliseconds: 45,
  });
  started[1]!.emit("message", { type: "timed", kind: "tool" });
  started[1]!.emit("message", { type: "served", kind: "other" });
  started[1]!.emit("message", "idle");
  expect(messages.slice(-4)).toEqual([
    [3, { type: "served", kind: "stop", launcher: "host" }],
    [3, { type: "timed", kind: "stop", milliseconds: 40 }],
    [3, { type: "timed", kind: "tool", milliseconds: null }],
    [3, { type: "timed", kind: "tool", milliseconds: 60, clientMilliseconds: 45 }],
  ]);
});

it("says when a lane may take a hook again: it loaded, its hook ended, or its connection was lost", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start });
  const taken: boolean[] = [];
  // As the server does: it offers a waiting prompt to the lane that became free.
  let offer = false;
  lanes.onFree(() => taken.push(offer && hand(lanes)));
  hand(lanes);
  expect(taken).toEqual([]);
  ready(started[0]!);
  expect(taken).toEqual([false]);
  const lost = socket();
  expect(lanes.hand(lost, request, Buffer.alloc(0))).toBe(true);
  offer = true;
  lost.emit("close");
  expect(taken).toEqual([false, true]);
  started[0]!.emit("message", { type: "idle" });
  expect(taken).toEqual([false, true, true]);
});

it("does not offer a lane again when a connection could not be sent to it", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start });
  hand(lanes);
  ready(started[0]!);
  const freed = vi.fn();
  lanes.onFree(freed);
  Object.assign(started[0]!, {
    send: () => {
      throw new Error("channel closed");
    },
  });
  expect(hand(lanes)).toBe(false);
  expect(freed).not.toHaveBeenCalled();
});

it("names the lanes that hold a hook, and says so of each it hands one, already counted as held", () => {
  const { start, started } = fakeLanes();
  const taken: [number, number[]][] = [];
  const lanes: ReturnType<typeof startTerminalContextLanes> = startTerminalContextLanes({
    start,
    onTaken: (lane) => taken.push([lane, lanes.held()]),
  });
  hand(lanes);
  ready(started[0]!);
  hand(lanes);
  hand(lanes);
  // Lane 3 still loads, so it holds nothing, and a hook that was not handed on took no lane.
  expect(lanes.held()).toEqual([2]);
  ready(started[1]!);
  hand(lanes);
  expect(taken).toEqual([
    [2, [2]],
    [3, [2, 3]],
  ]);
  started[0]!.emit("message", { type: "idle" });
  expect(lanes.held()).toEqual([3]);
});

it("stops a lane once it went unused, and starts it again on the next overflow", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 1,
    idleMilliseconds: 1000,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  // Used within the idle time, the lane stays: its clock starts again when it drains.
  await vi.advanceTimersByTimeAsync(900);
  expect(hand(lanes)).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(started[0]!.sent).toHaveLength(1);
  started[0]!.emit("message", { type: "idle" });
  await vi.advanceTimersByTimeAsync(999);
  expect(started[0]!.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(started[0]!.sent.at(-1)).toEqual({ type: "finish" });
  // Told to finish, it takes nothing more, and its exit is no reason to restart it.
  expect(hand(lanes)).toBe(false);
  started[0]!.exit();
  expect(exits).toEqual([[2, "retired"]]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(started).toHaveLength(1);
  // The next overflow starts the lane again.
  expect(hand(lanes)).toBe(false);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([2, 2]);
});

it("frees a lane whose handoff failed, so its client falls back and the lane serves again", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 1 });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  started[0]!.send = ((...values: unknown[]) => {
    (values.at(-1) as (error: Error) => void)(new Error("channel closed"));
    return false;
  }) as never;
  const handed = socket();
  expect(lanes.hand(handed, request, Buffer.alloc(0))).toBe(true);
  expect(handed.destroyed).toBe(true);
  expect(lanes.busy()).toBe(false);
});

/** A connected pair: the client end, and the end the server accepted and passes to a lane. */
async function connectedPair() {
  const root = await mkdtemp(resolve(tmpdir(), "lvpass-"));
  const path = resolve(root, "pair.s");
  let accepted!: (socket: Socket) => void;
  const serverEnd = new Promise<Socket>((done) => (accepted = done));
  const listener = createServer((accept) => accepted(accept));
  await new Promise<void>((done) => listener.listen(path, done));
  const client = connect(path);
  await new Promise<void>((done) => client.once("connect", done));
  const server = await serverEnd;
  sockets.push(client, server);
  pairs.push(async () => {
    await new Promise<void>((done) => listener.close(() => done()));
    await rm(root, { recursive: true, force: true });
  });
  return { client, server };
}

it("keeps its copy of a passed connection until the lane holds it, then closes it and says so", async () => {
  const { start, started } = fakeLanes();
  const releases: [number, number][] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 1,
    onRelease: (lane, bytesRead) => releases.push([lane, bytesRead]),
  });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  // A client that waits for `A`, as the launcher does: this process reads nothing after passing.
  const waiting = await connectedPair();
  expect(lanes.hand(waiting.server, request, Buffer.alloc(0))).toBe(true);
  await new Promise((done) => setTimeout(done, 30));
  // The copy stays open until the lane says it received its own.
  expect(waiting.server.destroyed).toBe(false);
  expect(started[0]!.sent).toHaveLength(1);
  // An answer that names another connection releases nothing.
  started[0]!.emit("message", { type: "received", id: 7 });
  expect(waiting.server.destroyed).toBe(false);
  started[0]!.emit("message", { type: "received", id: 1 });
  expect(waiting.server.destroyed).toBe(true);
  expect(started[0]!.sent.at(-1)).toEqual({ type: "released", id: 1, rest: "" });
  expect(releases).toEqual([[2, 0]]);
  // A second `received` releases nothing twice.
  started[0]!.emit("message", { type: "received", id: 1 });
  expect(started[0]!.sent).toHaveLength(2);
  started[0]!.emit("message", { type: "idle" });
  // A client that commits without waiting: what this process read meanwhile goes to the lane.
  const early = await connectedPair();
  expect(lanes.hand(early.server, request, Buffer.alloc(0))).toBe(true);
  early.client.write("G");
  await vi.waitFor(() => expect(early.server.readableLength).toBe(1));
  started[0]!.emit("message", { type: "received", id: 2 });
  expect(started[0]!.sent.at(-1)).toEqual({ type: "released", id: 2, rest: "Rw==" });
  expect(releases).toEqual([
    [2, 0],
    [2, 1],
  ]);
});

it("releases a passed connection whether or not anything watches the release", () => {
  const { start, started } = fakeLanes();
  // As the server runs it: with no `onRelease`.
  const lanes = startTerminalContextLanes({ start, count: 1 });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  const passed = socket();
  expect(lanes.hand(passed, request, Buffer.alloc(0))).toBe(true);
  started[0]!.emit("message", { type: "received", id: 1 });
  expect(passed.destroyed).toBe(true);
  expect(started[0]!.sent.at(-1)).toEqual({ type: "released", id: 1, rest: "" });
});

it("owes one time for each hook a lane holds, and counts it lost when the lane exits first", async () => {
  const { start, started } = fakeLanes();
  const lost: number[] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 1,
    onTimeLost: (lane) => lost.push(lane),
  });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  // Passed but not held yet: the client falls back if the lane dies, so no time is owed.
  expect(hand(lanes)).toBe(true);
  expect(lanes.owedTimes()).toBe(0);
  started[0]!.emit("message", { type: "received", id: 1 });
  expect(lanes.owedTimes()).toBe(1);
  // The hook's time arrived: nothing is owed and nothing is lost.
  started[0]!.emit("message", { type: "timed", kind: "prompt", milliseconds: 40 });
  expect(lanes.owedTimes()).toBe(0);
  started[0]!.emit("message", { type: "idle" });
  expect(hand(lanes)).toBe(true);
  started[0]!.emit("message", { type: "received", id: 2 });
  expect(lanes.owedTimes()).toBe(1);
  // The lane exits holding the hook, before its time reached this process.
  started[0]!.exit(OVERRUN);
  expect(lost).toEqual([2]);
  expect(lanes.owedTimes()).toBe(0);
  // Its replacement owes nothing, and a finish that ends a lane holding a hook counts it too.
  ready(started[1]!);
  expect(hand(lanes)).toBe(true);
  started[1]!.emit("message", { type: "received", id: 3 });
  const finished = lanes.finish();
  started[1]!.exit(0);
  await finished;
  expect(lost).toEqual([2, 2]);
});

it("gives up a connection whose client left before the lane held it, and tells the lane", async () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 1 });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  const { client, server } = await connectedPair();
  expect(lanes.hand(server, request, Buffer.alloc(0))).toBe(true);
  expect(lanes.busy()).toBe(true);
  // The client gave up waiting for `A` and left before the lane said it holds the connection.
  client.destroy();
  await vi.waitFor(() => expect(server.destroyed).toBe(true));
  expect(started[0]!.sent.at(-1)).toEqual({ type: "cancel", id: 1 });
  expect(lanes.busy()).toBe(false);
  // The lane takes the next request, and its late word about the first one releases nothing.
  const next = await connectedPair();
  expect(lanes.hand(next.server, request, Buffer.alloc(0))).toBe(true);
  started[0]!.emit("message", { type: "received", id: 1 });
  expect(next.server.destroyed).toBe(false);
  started[0]!.emit("message", { type: "received", id: 2 });
  expect(next.server.destroyed).toBe(true);
  expect(started[0]!.sent.at(-1)).toEqual({ type: "released", id: 2, rest: "" });
});

it("closes the connection it passed to a lane that died before it held it", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 1 });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  const passed = socket();
  expect(lanes.hand(passed, request, Buffer.alloc(0))).toBe(true);
  // The lane died without saying it received the connection: no copy is left open here, so the
  // client sees the close and falls back before committing.
  started[0]!.exit(1);
  expect(passed.destroyed).toBe(true);
  expect(lanes.busy()).toBe(false);
  // It crashed, so nothing replaces it at once.
  expect(start).toHaveBeenCalledTimes(1);
});

it("replaces a lane that served and exited at once, and holds no other lane back meanwhile", () => {
  const { start, started } = fakeLanes();
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  expect(hand(lanes)).toBe(false);
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  // The lane overran and exited to drop its abandoned work: a fresh one starts with no delay.
  started[0]!.exit(OVERRUN);
  expect(exits).toEqual([[2, "exited"]]);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([2, 2]);
  expect(lanes.busy()).toBe(false);
  // However often it exits after serving, its replacement never waits.
  for (let round = 0; round < 6; round += 1) {
    ready(started.at(-1)!);
    expect(hand(lanes)).toBe(true);
    started.at(-1)!.exit(OVERRUN);
  }
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  // While the replacement loads, a hook that overflows starts lane 3 instead of waiting for it.
  expect(hand(lanes)).toBe(false);
  expect(start.mock.calls.at(-1)).toEqual([3]);
  // Lane 3 is loading from that overflow, so the next one starts nothing more.
  expect(hand(lanes)).toBe(false);
  expect(start).toHaveBeenCalledTimes(9);
  ready(started.at(-2)!);
  expect(hand(lanes)).toBe(true);
  expect(started.at(-2)!.sent).toHaveLength(1);
});

it("makes a lane that failed before it served wait longer each time, for the next overflow", () => {
  const { start, started } = fakeLanes();
  let clock = 0;
  const lanes = startTerminalContextLanes({ start, count: 1, now: () => clock });
  const starts = () => start.mock.calls.length;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(1);
  // The lane's process failed before it loaded its runtime: nothing restarts it by itself,
  started[0]!.exit();
  expect(starts()).toBe(1);
  // and an overflow starts it again only after 200 ms,
  clock += 199;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(1);
  clock += 1;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(2);
  // then 400 ms after it failed again, also when it was ready but no request had reached it.
  ready(started[1]!);
  started[1]!.exit();
  clock += 399;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(2);
  clock += 1;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(3);
  // A lane that crashes on the hook it runs failed too: nothing replaces it at once, so the next
  // hooks are declined before they commit instead of being handed to a lane that loses them.
  ready(started[2]!);
  expect(hand(lanes)).toBe(true);
  started[2]!.exit(1);
  expect(starts()).toBe(3);
  clock += 799;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(3);
  clock += 1;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(4);
  // A lane that exits with code 0 while it holds a request was stopped, not overrun: no replacement.
  ready(started[3]!);
  expect(hand(lanes)).toBe(true);
  started[3]!.exit(0);
  expect(starts()).toBe(4);
  clock += 1600;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(5);
  // Once it serves a request to its end, the wait starts over.
  ready(started[4]!);
  expect(hand(lanes)).toBe(true);
  started[4]!.emit("message", { type: "idle" });
  started[4]!.exit(1);
  clock += 200;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(6);
});

it("starts the wait over for a lane that failed once, then ran and retired unused", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  let clock = 0;
  const lanes = startTerminalContextLanes({
    start,
    count: 1,
    idleMilliseconds: 1000,
    now: () => clock,
  });
  const starts = () => start.mock.calls.length;
  // It failed twice at start: the next failure would wait 800 ms.
  for (const wait of [200, 400]) {
    expect(hand(lanes)).toBe(false);
    started.at(-1)!.exit(1);
    clock += wait;
  }
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(3);
  // This time it loads, goes unused for the idle time, and retires.
  ready(started[2]!);
  await vi.advanceTimersByTimeAsync(1000);
  expect(started[2]!.sent.at(-1)).toEqual({ type: "finish" });
  started[2]!.exit(0);
  // Days later it fails at start once more: it waits 200 ms again, not 800.
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(4);
  started[3]!.exit(1);
  clock += 200;
  expect(hand(lanes)).toBe(false);
  expect(starts()).toBe(5);
});

/**
 * Lane processes that behave: each loads for `loadMs`, serves a hook in `hookMs`, and exits after
 * every `overrunEvery`-th hook the lanes served, as a lane does after work a deadline abandoned.
 */
function behavingLanes(options: { loadMs: number; hookMs: number; overrunEvery: number }) {
  let handled = 0;
  const { start } = fakeLanes();
  const behaving = vi.fn((number: number) => {
    const child = start(number);
    const loading = setTimeout(() => ready(child), options.loadMs);
    child.send = ((message: { type: string }, ...rest: unknown[]) => {
      const callback = rest.at(-1);
      if (typeof callback === "function") (callback as (error: null) => void)(null);
      if (message.type === "finish") {
        clearTimeout(loading);
        child.exit();
      } else {
        handled += 1;
        const overruns = handled % options.overrunEvery === 0;
        setTimeout(
          () => (overruns ? child.exit(OVERRUN) : child.emit("message", { type: "idle" })),
          options.hookMs,
        );
      }
      return true;
    }) as never;
    return child;
  });
  return { start: behaving };
}

/** One session's hooks, 430 ms apart and never two at once, all of them overflowing to the lanes. */
async function overflowingSession(lanes: ReturnType<typeof startTerminalContextLanes>) {
  let declined = 0;
  let longest = 0;
  let stretch = 0;
  for (let hook = 0; hook < 150; hook += 1) {
    if (hand(lanes)) stretch = 0;
    else {
      declined += 1;
      stretch += 1;
      longest = Math.max(longest, stretch);
    }
    await vi.advanceTimersByTimeAsync(430);
  }
  return { declined, longest };
}

it.each([
  // Only the hook that starts the lane is declined: its replacement is ready before the next hook.
  { overrunEvery: 12, loadMs: 300, declines: 1, stretch: 1 },
  { overrunEvery: 4, loadMs: 300, declines: 1, stretch: 1 },
  // A lane that loads slower than hooks arrive: two hooks pass while the first lane loads, and
  // one more starts the other lane, which then covers every restart.
  { overrunEvery: 4, loadMs: 600, declines: 3, stretch: 2 },
])(
  "keeps serving one session when every $overrunEvery-th hook overruns and a lane loads in $loadMs ms",
  async ({ overrunEvery, loadMs, declines, stretch }) => {
    vi.useFakeTimers();
    const { start } = behavingLanes({ loadMs, hookMs: 100, overrunEvery });
    const lanes = startTerminalContextLanes({ start });
    const { declined, longest } = await overflowingSession(lanes);
    // 150 hooks: no stretch of declines follows an overrun, however many there are.
    expect({ declined, longest }).toEqual({ declined: declines, longest: stretch });
    await lanes.finish();
  },
);

it("finishes by letting every lane finish its hook, and restarts none meanwhile", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  // Nothing running: finishing has nothing to wait for.
  await lanes.finish();
  const again = startTerminalContextLanes({
    start,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  expect(hand(again)).toBe(false);
  ready(started[0]!);
  expect(hand(again)).toBe(true);
  expect(hand(again)).toBe(false);
  ready(started[1]!);
  // Lane 3 failed before it served: it is not running when the server stops.
  started[1]!.exit();
  let done = false;
  const finishing = again.finish().then(() => (done = true));
  expect(started[0]!.sent.at(-1)).toEqual({ type: "finish" });
  expect(hand(again)).toBe(false);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(started).toHaveLength(2);
  expect(done).toBe(false);
  // The lane that held a hook exits once it finished: no replacement starts for it now.
  started[0]!.exit();
  await finishing;
  expect(started).toHaveLength(2);
  // Only the lane that exited on its own counts as an exit, not the one told to finish.
  expect(exits).toEqual([[3, "exited"]]);
});

it("says what each lane holds at a busy decline, and unknown when a busy lane does not answer (ADR-0816)", async () => {
  vi.useFakeTimers();
  let clock = 1000;
  const { start, started } = fakeLanes();
  const messages: unknown[] = [];
  const lanes = startTerminalContextLanes({
    start,
    idleMilliseconds: 5000,
    now: () => clock,
    onMessage: (lane, message) => messages.push([lane, message]),
  });
  const stopped = { lane: 3, state: "stopped" };
  const holding = (phase: string | null, work: string[] | null) => ({
    lane: 2,
    state: "holding",
    holding: { kind: "prompt", heldMilliseconds: 40, phase, work },
  });
  expect(await lanes.slots()).toEqual([{ lane: 2, state: "stopped" }, stopped]);
  expect(hand(lanes)).toBe(false);
  expect(await lanes.slots()).toEqual([{ lane: 2, state: "loading" }, stopped]);
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  clock += 40;
  // Passed, but the lane does not hold the connection yet: nothing runs for it there.
  expect(await lanes.slots()).toEqual([holding("handoff", []), stopped]);
  started[0]!.emit("message", { type: "received", id: 1 });
  // Held: the lane is asked, and its answer names the phase and the work.
  const answered = lanes.slots();
  expect(started[0]!.sent.at(-1)).toEqual({ type: "holding", query: 1 });
  // A malformed answer, or one to another question, answers nothing.
  started[0]!.emit("message", { type: "holding", query: 1, report: { phase: "lunch", work: [] } });
  started[0]!.emit("message", {
    type: "holding",
    query: 1,
    report: { phase: "hook", work: ["/"] },
  });
  started[0]!.emit("message", { type: "holding", query: 9, report: { phase: "hook", work: [] } });
  started[0]!.emit("message", {
    type: "holding",
    query: 1,
    report: { phase: "records", work: ["claim_record", "prompt_memory"] },
  });
  expect(await answered).toEqual([holding("records", ["claim_record", "prompt_memory"]), stopped]);
  // A lane that holds nothing any more, its idle on the way, is free.
  const between = lanes.slots();
  started[0]!.emit("message", { type: "holding", query: 2, report: null });
  expect(await between).toEqual([{ lane: 2, state: "free" }, stopped]);
  // No answer within a second: it holds a hook, and what it does there is unknown.
  let silent: unknown = null;
  void lanes.slots().then((slots) => (silent = slots));
  await vi.advanceTimersByTimeAsync(999);
  expect(silent).toBe(null);
  await vi.advanceTimersByTimeAsync(1);
  expect(silent).toEqual([holding(null, null), stopped]);
  // Answers reach no listener of the server's: it saw only the lane's ready.
  expect(messages).toEqual([[2, { type: "ready" }]]);
  started[0]!.emit("message", { type: "idle" });
  expect(await lanes.slots()).toEqual([{ lane: 2, state: "free" }, stopped]);
  Object.assign(started[0]!, { connected: false });
  expect(await lanes.slots()).toEqual([{ lane: 2, state: "unreachable" }, stopped]);
  Object.assign(started[0]!, { connected: true });
  // Unused, it is told to finish; the next overflow starts lane 3, which fails while loading.
  await vi.advanceTimersByTimeAsync(5000);
  expect(await lanes.slots()).toEqual([{ lane: 2, state: "finishing" }, stopped]);
  expect(hand(lanes)).toBe(false);
  started[1]!.exit(1);
  const finishing = { lane: 2, state: "finishing" };
  expect(await lanes.slots()).toEqual([finishing, { lane: 3, state: "failure_wait" }]);
  clock += 200;
  expect(await lanes.slots()).toEqual([finishing, stopped]);
});

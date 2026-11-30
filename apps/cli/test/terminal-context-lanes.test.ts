import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";
import { startTerminalContextLanes } from "../src/terminal-context-lanes.js";

afterEach(() => {
  vi.useRealTimers();
});

const request = { kind: "prompt" } as TerminalContextRequest;

/** Lane process stand-ins: each records what it was sent and exits when told to. */
function fakeLanes() {
  const started: (ChildProcess & { sent: unknown[]; exit: () => void })[] = [];
  const start = vi.fn((_number: number) => {
    const child = new EventEmitter() as ChildProcess & { sent: unknown[]; exit: () => void };
    Object.assign(child, {
      sent: [],
      connected: true,
      exitCode: null,
      send: (message: unknown, _handle?: unknown, callback?: (error: Error | null) => void) => {
        child.sent.push(message);
        callback?.(null);
        return true;
      },
      exit: () => {
        Object.assign(child, { connected: false, exitCode: 0 });
        child.emit("close", 0);
      },
    });
    started.push(child);
    return child;
  });
  return { start, started };
}

const sockets: Socket[] = [];
function socket() {
  const created = new Socket();
  sockets.push(created);
  return created;
}
afterEach(() => {
  for (const each of sockets.splice(0)) each.destroy();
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
  expect(started[0]!.sent).toEqual([{ type: "request", request, rest: "Rw==" }]);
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
  started[1]!.emit("message", { type: "answered", kind: "stop", milliseconds: 40 });
  started[1]!.emit("message", { type: "served", kind: "other" });
  started[1]!.emit("message", "idle");
  expect(messages.slice(-2)).toEqual([
    [3, { type: "served", kind: "stop", launcher: "host" }],
    [3, { type: "answered", kind: "stop", milliseconds: 40 }],
  ]);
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
  started[0]!.send = ((_message: unknown, _handle: unknown, callback: (error: Error) => void) => {
    callback(new Error("channel closed"));
    return false;
  }) as never;
  const handed = socket();
  expect(lanes.hand(handed, request, Buffer.alloc(0))).toBe(true);
  expect(handed.destroyed).toBe(true);
  expect(lanes.busy()).toBe(false);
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
  started[0]!.exit();
  expect(exits).toEqual([[2, "exited"]]);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([2, 2]);
  expect(lanes.busy()).toBe(false);
  // However often it exits after serving, its replacement never waits.
  for (let round = 0; round < 6; round += 1) {
    ready(started.at(-1)!);
    expect(hand(lanes)).toBe(true);
    started.at(-1)!.exit();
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
  // Once it serves, the wait starts over.
  ready(started[2]!);
  expect(hand(lanes)).toBe(true);
  started[2]!.exit();
  expect(starts()).toBe(4);
  started[3]!.exit();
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
    child.send = ((
      message: { type: string },
      _handle: unknown,
      callback?: (error: null) => void,
    ) => {
      callback?.(null);
      if (message.type === "finish") {
        clearTimeout(loading);
        child.exit();
      } else {
        handled += 1;
        const overruns = handled % options.overrunEvery === 0;
        setTimeout(
          () => (overruns ? child.exit() : child.emit("message", { type: "idle" })),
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

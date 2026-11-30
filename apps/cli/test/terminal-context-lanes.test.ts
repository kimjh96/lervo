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

it("runs only the first lane, and starts the next one when a hook finds every lane busy", () => {
  const { start, started } = fakeLanes();
  const messages: unknown[] = [];
  const starts: number[] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 3,
    onMessage: (lane, message) => messages.push([lane, message]),
    onStart: (lane) => starts.push(lane),
  });
  expect(starts).toEqual([1]);
  // A lane that has not loaded its runtime yet takes nothing, and is no reason to start another.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([1]);
  ready(started[0]!);
  expect(lanes.busy()).toBe(false);
  expect(lanes.hand(socket(), request, Buffer.from("G"))).toBe(true);
  expect(started[0]!.sent).toEqual([{ type: "request", request, rest: "Rw==" }]);
  expect(lanes.busy()).toBe(true);
  // The first overflow is declined, and starts the second lane for the hooks after it.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([1, 2]);
  // While that lane loads, a burst starts no third process.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([1, 2]);
  ready(started[1]!);
  expect(hand(lanes)).toBe(true);
  expect(started[1]!.sent).toHaveLength(1);
  // Both busy: the next overflow starts the third lane, and no hook starts a fourth.
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([1, 2, 3]);
  ready(started[2]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  expect(starts).toEqual([1, 2, 3]);
  // The first lane drained: it takes the next one, before any higher lane.
  started[1]!.emit("message", { type: "idle" });
  started[0]!.emit("message", { type: "idle" });
  expect(hand(lanes)).toBe(true);
  expect(started[0]!.sent).toHaveLength(2);
  // Stats messages reach the server; anything malformed does not.
  started[2]!.emit("message", { type: "served", kind: "stop", launcher: "host" });
  started[2]!.emit("message", { type: "answered", kind: "stop", milliseconds: 40 });
  started[2]!.emit("message", { type: "served", kind: "other" });
  started[2]!.emit("message", "idle");
  expect(messages.slice(-2)).toEqual([
    [3, { type: "served", kind: "stop", launcher: "host" }],
    [3, { type: "answered", kind: "stop", milliseconds: 40 }],
  ]);
});

it("stops a lane after the first once it went unused, and starts it again on the next overflow", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 2,
    idleMilliseconds: 1000,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  ready(started[1]!);
  // Used within the idle time, the second lane stays: its clock starts again when it drains.
  await vi.advanceTimersByTimeAsync(900);
  expect(hand(lanes)).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(started[1]!.sent).toHaveLength(1);
  started[1]!.emit("message", { type: "idle" });
  await vi.advanceTimersByTimeAsync(999);
  expect(started[1]!.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(started[1]!.sent.at(-1)).toEqual({ type: "finish" });
  // Told to finish, it takes nothing more, and its exit is no reason to restart it.
  expect(hand(lanes)).toBe(false);
  started[1]!.exit();
  expect(exits).toEqual([[2, "retired"]]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(started).toHaveLength(2);
  // The first lane never retires.
  expect(started[0]!.sent.some((sent) => (sent as { type: string }).type === "finish")).toBe(false);
  // The next overflow starts the second lane again.
  expect(hand(lanes)).toBe(false);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 2]);
});

it("frees a lane whose handoff failed, so its client falls back and the lane serves again", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 1 });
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

it("restarts a lane that exits, alone, backing off while it keeps failing", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  let clock = 0;
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 2,
    now: () => clock,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  ready(started[1]!);
  // The lane that held the request overran and exited: the other lane still serves.
  started[0]!.exit();
  expect(exits).toEqual([[1, "exited"]]);
  expect(lanes.busy()).toBe(false);
  expect(hand(lanes)).toBe(true);
  expect(started[1]!.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(399);
  expect(started).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 1]);
  // One that served for a while restarts at the first delay again.
  ready(started[2]!);
  clock += 120_000;
  started[2]!.exit();
  await vi.advanceTimersByTimeAsync(200);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 1, 1]);
  // A lane after the first that served restarts too, while it is still in use.
  started[1]!.exit();
  await vi.advanceTimersByTimeAsync(400);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 1, 1, 2]);
});

it("leaves a lane after the first that never became ready to the next overflow", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 2 });
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  // The second lane's process failed before it loaded its runtime: no restart loop.
  started[1]!.exit();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(started).toHaveLength(2);
  expect(hand(lanes)).toBe(false);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 2]);
});

it("finishes by letting every lane finish its hook, and restarts none meanwhile", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const exits: [number, string][] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 2,
    onExit: (lane, exit) => exits.push([lane, exit]),
  });
  ready(started[0]!);
  expect(hand(lanes)).toBe(true);
  expect(hand(lanes)).toBe(false);
  ready(started[1]!);
  started[0]!.exit();
  let done = false;
  const finishing = lanes.finish().then(() => (done = true));
  expect(started[1]!.sent).toEqual([{ type: "finish" }]);
  expect(hand(lanes)).toBe(false);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(started).toHaveLength(2);
  expect(done).toBe(false);
  started[1]!.exit();
  await finishing;
  expect(started).toHaveLength(2);
  // Only the lane that exited on its own counts as an exit, not the one told to finish.
  expect(exits).toEqual([[1, "exited"]]);
});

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

it("hands each request to the lowest free lane that is ready, and none once all are busy", () => {
  const { start, started } = fakeLanes();
  const messages: unknown[] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 3,
    onMessage: (lane, message) => messages.push([lane, message]),
  });
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 3]);
  // A lane that has not loaded its runtime yet takes nothing.
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(false);
  for (const child of started) child.emit("message", { type: "ready" });
  expect(lanes.busy()).toBe(false);
  expect(lanes.hand(socket(), request, Buffer.from("G"))).toBe(true);
  expect(started[0]!.sent).toEqual([{ type: "request", request, rest: "Rw==" }]);
  expect(lanes.busy()).toBe(true);
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(true);
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(true);
  expect(started.map((child) => child.sent.length)).toEqual([1, 1, 1]);
  // Every lane holds a request: the server declines the next one as busy.
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(false);
  // The second lane drained: it takes the next one.
  started[1]!.emit("message", { type: "idle" });
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(true);
  expect(started[1]!.sent).toHaveLength(2);
  // Stats messages reach the server; anything malformed does not.
  started[2]!.emit("message", { type: "served", kind: "stop", launcher: "host" });
  started[2]!.emit("message", { type: "answered", kind: "stop", milliseconds: 40 });
  started[2]!.emit("message", { type: "served", kind: "other" });
  started[2]!.emit("message", "idle");
  expect(messages.slice(3)).toEqual([
    [2, { type: "idle" }],
    [3, { type: "served", kind: "stop", launcher: "host" }],
    [3, { type: "answered", kind: "stop", milliseconds: 40 }],
  ]);
});

it("frees a lane whose handoff failed, so its client falls back and the lane serves again", () => {
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 1 });
  started[0]!.emit("message", { type: "ready" });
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
  const exits: number[] = [];
  const lanes = startTerminalContextLanes({
    start,
    count: 2,
    now: () => clock,
    onExit: (lane) => exits.push(lane),
  });
  for (const child of started) child.emit("message", { type: "ready" });
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(true);
  // The lane that held the request overran and exited: the other lane still serves.
  started[0]!.exit();
  expect(exits).toEqual([1]);
  expect(lanes.busy()).toBe(false);
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(true);
  expect(started[1]!.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(399);
  expect(started).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 1]);
  // One that served for a while restarts at the first delay again.
  clock += 120_000;
  started[2]!.exit();
  await vi.advanceTimersByTimeAsync(200);
  expect(start.mock.calls.map(([lane]) => lane)).toEqual([1, 2, 1, 1]);
});

it("finishes by letting every lane finish its hook, and restarts none meanwhile", async () => {
  vi.useFakeTimers();
  const { start, started } = fakeLanes();
  const lanes = startTerminalContextLanes({ start, count: 2 });
  for (const child of started) child.emit("message", { type: "ready" });
  started[1]!.exit();
  let done = false;
  const finishing = lanes.finish().then(() => (done = true));
  expect(started[0]!.sent).toEqual([{ type: "finish" }]);
  expect(lanes.hand(socket(), request, Buffer.alloc(0))).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(started).toHaveLength(2);
  expect(done).toBe(false);
  started[0]!.exit();
  await finishing;
  expect(started).toHaveLength(2);
});

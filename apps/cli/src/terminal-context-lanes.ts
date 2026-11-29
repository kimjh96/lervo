// ADR-0677: the context server's lanes. The process that owns the socket checks each request and
// hands it, with its connection, to a lane: a worker process that serves one hook at a time. One
// long Stop or prompt then holds one lane instead of turning every other session's hook away.
// Each lane keeps the one-at-a-time rules of resident-context-socket.md by being its own process:
// a session's values apply to the whole process for one request, and a lane whose work a deadline
// abandoned exits, so that work never runs into the next request.
import type { ChildProcess } from "node:child_process";

import type { TerminalContextKind, TerminalContextRequest } from "./terminal-context-request.js";
import type { TerminalContextLanes } from "./terminal-context-server.js";

/** Lanes per host. Each one is a Node process with the hook runtime loaded. */
export const TERMINAL_CONTEXT_LANE_COUNT = 3;
/** The runtime argument that starts a lane instead of a server: `context-server --lane <n>`. */
export const TERMINAL_CONTEXT_LANE_FLAG = "--lane";
const FIRST_RESTART_MILLISECONDS = 200;
const LAST_RESTART_MILLISECONDS = 60_000;
/** A lane that ran this long before exiting restarts at the first delay again. */
const STABLE_MILLISECONDS = 60_000;

/** What a lane sends the server that owns it. */
export type TerminalContextLaneMessage =
  | { type: "ready" }
  /** The lane holds no request any more: the last one drained, or its client left. */
  | { type: "idle" }
  | { type: "served"; kind: TerminalContextKind; launcher?: string }
  | { type: "answered"; kind: TerminalContextKind; milliseconds: number };

/** What the server sends a lane. The request's connection travels with `request`. */
export type TerminalContextLaneCommand =
  { type: "request"; request: TerminalContextRequest; rest: string } | { type: "finish" };

const KINDS = new Set(["prompt", "stop", "tool"]);

function laneMessage(value: unknown): TerminalContextLaneMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  if (message.type === "ready" || message.type === "idle")
    return { type: message.type } as TerminalContextLaneMessage;
  if (typeof message.kind !== "string" || !KINDS.has(message.kind)) return null;
  const kind = message.kind as TerminalContextKind;
  if (message.type === "served")
    return typeof message.launcher === "string"
      ? { type: "served", kind, launcher: message.launcher }
      : { type: "served", kind };
  if (message.type === "answered" && typeof message.milliseconds === "number")
    return { type: "answered", kind, milliseconds: message.milliseconds };
  return null;
}

interface Lane {
  readonly number: number;
  child: ChildProcess | null;
  /** The lane loaded its runtime and listens for requests. */
  ready: boolean;
  /** The lane holds a request, from its handoff until the lane says it is idle. */
  busy: boolean;
  startedAt: number;
  delay: number;
  restart: NodeJS.Timeout | null;
}

/**
 * Starts `count` lanes and keeps them running: a lane that exits restarts after 200 milliseconds,
 * doubling up to a minute while it keeps failing. A request goes to the lowest-numbered free lane,
 * so the first lane stays warm and the others take only what overflows it.
 */
export function startTerminalContextLanes(input: {
  /** Starts lane `number`'s process, with an IPC channel. */
  start: (number: number) => ChildProcess;
  count?: number;
  onMessage?: (number: number, message: TerminalContextLaneMessage) => void;
  onExit?: (number: number) => void;
  now?: () => number;
}): TerminalContextLanes {
  const now = input.now ?? (() => Date.now());
  let finishing = false;
  let finished: (() => void) | null = null;
  const lanes: Lane[] = Array.from(
    { length: input.count ?? TERMINAL_CONTEXT_LANE_COUNT },
    (_, i) => ({
      number: i + 1,
      child: null,
      ready: false,
      busy: false,
      startedAt: 0,
      delay: FIRST_RESTART_MILLISECONDS,
      restart: null,
    }),
  );
  const allExited = () => lanes.every((lane) => lane.child === null);

  const launch = (lane: Lane) => {
    const child = input.start(lane.number);
    Object.assign(lane, { child, ready: false, busy: false, startedAt: now() });
    child.on("error", () => undefined);
    child.on("message", (value: unknown) => {
      const message = laneMessage(value);
      if (lane.child !== child || message === null) return;
      if (message.type === "ready") lane.ready = true;
      else if (message.type === "idle") lane.busy = false;
      input.onMessage?.(lane.number, message);
    });
    // `close` also follows a spawn that failed, which emits no `exit`.
    child.once("close", () => {
      if (lane.child !== child) return;
      Object.assign(lane, { child: null, ready: false, busy: false });
      input.onExit?.(lane.number);
      if (finishing) {
        if (allExited()) finished?.();
        return;
      }
      lane.delay =
        now() - lane.startedAt >= STABLE_MILLISECONDS
          ? FIRST_RESTART_MILLISECONDS
          : Math.min(lane.delay * 2, LAST_RESTART_MILLISECONDS);
      lane.restart = setTimeout(() => {
        lane.restart = null;
        if (!finishing) launch(lane);
      }, lane.delay);
    });
  };
  for (const lane of lanes) launch(lane);

  return {
    hand(socket, request, rest) {
      if (finishing) return false;
      const lane = lanes.find((each) => each.ready && !each.busy && each.child?.connected);
      if (lane === undefined) return false;
      const child = lane.child!;
      lane.busy = true;
      // The client sends nothing more until the lane answers `A`; nothing here may read it.
      socket.pause();
      try {
        child.send(
          {
            type: "request",
            request,
            rest: rest.toString("base64"),
          } satisfies TerminalContextLaneCommand,
          socket,
          (error) => {
            // A lane that never received the connection never answers it, so its client falls
            // back before committing.
            if (error === null || error === undefined) return;
            if (lane.child === child) lane.busy = false;
            socket.destroy();
          },
        );
      } catch {
        lane.busy = false;
        socket.resume();
        return false;
      }
      return true;
    },
    busy: () => lanes.some((lane) => lane.busy),
    finish() {
      finishing = true;
      for (const lane of lanes) {
        if (lane.restart !== null) clearTimeout(lane.restart);
        lane.restart = null;
        // A lane that cannot be told exits when its channel closes, which this process's exit does.
        try {
          if (lane.child?.connected === true)
            lane.child.send({ type: "finish" } satisfies TerminalContextLaneCommand);
        } catch {
          // Its channel already closed: the lane finishes and exits on its own.
        }
      }
      return allExited()
        ? Promise.resolve()
        : new Promise<void>((resolveFinished) => (finished = resolveFinished));
    },
  };
}

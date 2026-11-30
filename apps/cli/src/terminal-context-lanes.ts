// ADR-0677: the context server's lanes. The process that owns the socket checks each request and
// hands it, with its connection, to a lane: a worker process that serves one hook at a time. One
// long Stop or prompt then holds one lane instead of turning every other session's hook away.
// Only the first lane always runs. The others start when a hook finds every running lane busy and
// stop once unused for five minutes, so an idle host pays for one lane.
// Each lane keeps the one-at-a-time rules of resident-context-socket.md by being its own process:
// a session's values apply to the whole process for one request, and a lane whose work a deadline
// abandoned exits, so that work never runs into the next request.
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

import type { TerminalContextKind, TerminalContextRequest } from "./terminal-context-request.js";
import type { TerminalContextLanes } from "./terminal-context-server.js";

/** The most lanes a host runs at once. Each one is a Node process with the hook runtime loaded. */
export const TERMINAL_CONTEXT_LANE_COUNT = 3;
/** A lane after the first stops once no request reached it for this long. */
export const TERMINAL_CONTEXT_LANE_IDLE_MILLISECONDS = 5 * 60_000;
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
  /** The lane should run: the first lane always, another from an overflow until it retires. */
  wanted: boolean;
  /** The lane loaded its runtime and listens for requests. */
  ready: boolean;
  /** The lane holds a request, from its handoff until the lane says it is idle. */
  busy: boolean;
  startedAt: number;
  delay: number;
  restart: NodeJS.Timeout | null;
  /** Ends a lane after the first once nothing reached it for the idle time. */
  retire: NodeJS.Timeout | null;
}

/** Why a lane's process ended: the server retired it as unused, or it exited on its own. */
export type TerminalContextLaneExit = "retired" | "exited";

/** Tells a lane something; one whose channel already closed finishes and exits on its own. */
function tell(lane: Lane, command: TerminalContextLaneCommand): void {
  try {
    if (lane.child?.connected === true) lane.child.send(command);
  } catch {
    // Nothing to tell: the lane exits when its channel closes.
  }
}

/**
 * Passes a request and its connection to `lane`. False when nothing could be sent. `lost` runs
 * when the connection never reached the lane: the lane then never answers it, so the connection
 * is destroyed and its client falls back before committing.
 */
function passConnection(
  lane: Lane,
  socket: Socket,
  request: TerminalContextRequest,
  rest: Buffer,
  lost: () => void,
): boolean {
  const child = lane.child!;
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
        if (error === null || error === undefined) return;
        if (lane.child === child) lost();
        socket.destroy();
      },
    );
    return true;
  } catch {
    socket.resume();
    return false;
  }
}

/**
 * Keeps the first lane running and starts the others on demand. A request goes to the
 * lowest-numbered free lane, so the first lane stays warm. A request that finds every running lane
 * busy is not handed on, and starts the next lane for the hooks after it, one lane at a time. A
 * lane after the first is told to finish once no request reached it for `idleMilliseconds`. A lane
 * that exits on its own restarts after 200 milliseconds, doubling up to a minute while it keeps
 * failing; one that never became ready waits for the next overflow instead.
 */
export function startTerminalContextLanes(input: {
  /** Starts lane `number`'s process, with an IPC channel. */
  start: (number: number) => ChildProcess;
  count?: number;
  idleMilliseconds?: number;
  onMessage?: (number: number, message: TerminalContextLaneMessage) => void;
  onStart?: (number: number) => void;
  onExit?: (number: number, exit: TerminalContextLaneExit) => void;
  now?: () => number;
}): TerminalContextLanes {
  const now = input.now ?? (() => Date.now());
  const idleMilliseconds = input.idleMilliseconds ?? TERMINAL_CONTEXT_LANE_IDLE_MILLISECONDS;
  let finishing = false;
  let finished: (() => void) | null = null;
  const lanes: Lane[] = Array.from(
    { length: input.count ?? TERMINAL_CONTEXT_LANE_COUNT },
    (_, i) => ({
      number: i + 1,
      child: null,
      wanted: i === 0,
      ready: false,
      busy: false,
      startedAt: 0,
      delay: FIRST_RESTART_MILLISECONDS,
      restart: null,
      retire: null,
    }),
  );
  const allExited = () => lanes.every((lane) => lane.child === null);
  const disarm = (lane: Lane) => {
    if (lane.retire !== null) clearTimeout(lane.retire);
    lane.retire = null;
  };
  /** Counts a lane after the first as unused from now. */
  const arm = (lane: Lane) => {
    disarm(lane);
    if (lane.number === 1 || !lane.wanted || finishing) return;
    lane.retire = setTimeout(() => {
      lane.retire = null;
      if (lane.busy || lane.child === null) return;
      // Told to finish, it takes nothing more; the next overflow starts a fresh one.
      Object.assign(lane, { wanted: false, ready: false });
      tell(lane, { type: "finish" });
    }, idleMilliseconds);
    lane.retire.unref();
  };

  const launch = (lane: Lane) => {
    const child = input.start(lane.number);
    Object.assign(lane, { child, ready: false, busy: false, startedAt: now() });
    input.onStart?.(lane.number);
    child.on("error", () => undefined);
    child.on("message", (value: unknown) => {
      const message = laneMessage(value);
      if (lane.child !== child || message === null) return;
      if (message.type === "ready") {
        // A lane told to finish before it was ready stays out of service.
        lane.ready = lane.wanted;
        arm(lane);
      } else if (message.type === "idle") {
        lane.busy = false;
        arm(lane);
      }
      input.onMessage?.(lane.number, message);
    });
    // `close` also follows a spawn that failed, which emits no `exit`.
    child.once("close", () => {
      if (lane.child !== child) return;
      const served = lane.ready || lane.busy;
      const retired = !lane.wanted;
      disarm(lane);
      Object.assign(lane, { child: null, ready: false, busy: false });
      // A lane the stopping server told to finish neither retired nor exited on its own.
      if (finishing) {
        if (allExited()) finished?.();
        return;
      }
      input.onExit?.(lane.number, retired ? "retired" : "exited");
      // A lane after the first that never served waits for the next overflow instead of looping.
      if (lane.number !== 1 && !served) lane.wanted = false;
      if (!lane.wanted) return;
      lane.delay =
        now() - lane.startedAt >= STABLE_MILLISECONDS
          ? FIRST_RESTART_MILLISECONDS
          : Math.min(lane.delay * 2, LAST_RESTART_MILLISECONDS);
      lane.restart = setTimeout(() => {
        lane.restart = null;
        if (!finishing && lane.wanted) launch(lane);
      }, lane.delay);
    });
  };
  launch(lanes[0]!);

  /**
   * Every running lane is busy: starts the next lane, unless one is already on its way up, so a
   * burst starts one process, not one per declined hook.
   */
  const overflow = () => {
    if (lanes.some((lane) => lane.wanted && !lane.ready && !lane.busy)) return;
    const next = lanes.find((lane) => !lane.wanted && lane.child === null);
    if (next === undefined) return;
    Object.assign(next, { wanted: true, delay: FIRST_RESTART_MILLISECONDS });
    launch(next);
  };

  return {
    hand(socket, request, rest) {
      if (finishing) return false;
      const lane = lanes.find((each) => each.ready && !each.busy && each.child?.connected);
      if (lane === undefined) {
        overflow();
        return false;
      }
      lane.busy = true;
      disarm(lane);
      const free = () => {
        lane.busy = false;
        arm(lane);
      };
      if (passConnection(lane, socket, request, rest, free)) return true;
      free();
      return false;
    },
    busy: () => lanes.some((lane) => lane.busy),
    finish() {
      finishing = true;
      for (const lane of lanes) {
        if (lane.restart !== null) clearTimeout(lane.restart);
        lane.restart = null;
        disarm(lane);
        // A lane that cannot be told exits when its channel closes, which this process's exit does.
        tell(lane, { type: "finish" });
      }
      return allExited()
        ? Promise.resolve()
        : new Promise<void>((resolveFinished) => (finished = resolveFinished));
    },
  };
}

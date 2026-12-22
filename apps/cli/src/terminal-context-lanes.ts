// ADR-0677: the context server's lanes. The server serves one hook at a time itself. A hook that
// arrives meanwhile goes, with its connection, to a lane: a child process that also serves one hook
// at a time. One long Stop or prompt then no longer turns every other session's hook away. Each
// lane keeps the one-at-a-time rules of resident-context-socket.md by being its own process: a
// session's values apply to the whole process for one request, and a lane whose work a deadline
// abandoned exits, so that work never runs into the next request. No lane runs on an idle host:
// a lane starts when a hook overflows and stops once unused for five minutes.
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

import {
  parseTerminalContextLaneMessage,
  type TerminalContextLaneCommand,
  type TerminalContextLaneMessage,
} from "./terminal-context-lane-protocol.js";
import {
  TERMINAL_CONTEXT_OVERRUN_EXIT_CODE,
  type TerminalContextRequest,
} from "./terminal-context-request.js";
import {
  terminalContextHoldingQuestions,
  terminalContextLaneSlots,
  type TerminalContextLaneHeld,
} from "./terminal-context-holding.js";
import type { TerminalContextLanes } from "./terminal-context-server.js";

/** The most lanes a host runs at once. Each one is a Node process with the hook runtime loaded. */
export const TERMINAL_CONTEXT_LANE_COUNT = 2;
/** The first lane's number. The server itself counts as lane 1 in the stats. */
const FIRST_LANE_NUMBER = 2;
/** A lane stops once no request reached it for this long. */
export const TERMINAL_CONTEXT_LANE_IDLE_MILLISECONDS = 5 * 60_000;
/** The runtime argument that starts a lane instead of a server: `context-server --lane <n>`. */
export const TERMINAL_CONTEXT_LANE_FLAG = "--lane";
/** How long a lane that died before it served anything waits before an overflow starts it again. */
const FIRST_FAILURE_WAIT_MILLISECONDS = 200;
const LAST_FAILURE_WAIT_MILLISECONDS = 60_000;

interface Lane {
  readonly number: number;
  child: ChildProcess | null;
  /** The lane should run: from the overflow that started it until it retires or fails. */
  wanted: boolean;
  /** The lane loaded its runtime and listens for requests. */
  ready: boolean;
  /**
   * The request the lane holds, from its handoff until the lane says it is idle: its kind and
   * when it was handed over, which a busy decline names (ADR-0816).
   */
  busy: TerminalContextLaneHeld | null;
  /** A request reached this process, so its exit follows work, not a failure to start. */
  served: boolean;
  /**
   * The lane holds a hook since this process released its connection, and that hook's time has
   * not arrived. The lane times every hook it took once, so its exit or this process's own loses
   * that time unless it is counted as untimed.
   */
  owesTime: boolean;
  /** The server's copy of the connection it passed, until the lane says it holds its own. */
  passing: { socket: Socket; id: number; stopWatching: () => void } | null;
  /** An overflow started this process and it is still loading. */
  overflowStart: boolean;
  /** The wait after this lane's next failure; it doubles while the lane keeps failing. */
  failureWait: number;
  /** No overflow starts the lane before this time, after it failed. */
  notBefore: number;
  /** Ends the lane once nothing reached it for the idle time. */
  retire: NodeJS.Timeout | null;
}

/** A lane with no process, which no overflow has asked for yet. */
function stoppedLane(number: number): Lane {
  return {
    number,
    child: null,
    wanted: false,
    ready: false,
    busy: null,
    served: false,
    owesTime: false,
    passing: null,
    overflowStart: false,
    failureWait: FIRST_FAILURE_WAIT_MILLISECONDS,
    notBefore: 0,
    retire: null,
  };
}

/** The server's lanes, as the process that owns them sees them. */
export interface TerminalContextLaneSet extends TerminalContextLanes {
  /**
   * How many hooks the lanes hold whose time has not reached this process. A process that exits
   * now loses those times, so it counts them as untimed first.
   */
  owedTimes(): number;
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

/** Asks a busy lane what it holds, under the question's number. */
function askHolding(lane: Lane, query: number): void {
  tell(lane, { type: "holding", query });
}

/**
 * Passes a request and its connection to `lane`, keeping this process's copy until the lane says
 * it received its own. Node otherwise keeps reading the passed handle here until the lane
 * acknowledges it, and drops what it reads: a client's commit byte among it. False when nothing
 * could be sent. `lost` runs when the connection never reached the lane, or its client left before
 * the lane held it: nothing will answer it, so this copy is closed too.
 */
function passConnection(
  lane: Lane,
  socket: Socket,
  id: number,
  request: TerminalContextRequest,
  rest: Buffer,
  lost: () => void,
): boolean {
  const child = lane.child!;
  // What this copy still reads stays in its buffer, for the lane, instead of being emitted. Looking
  // without taking lets the stream notice a client that left.
  socket.pause();
  const look = () => void socket.read(0);
  const left = () => {
    if (lane.passing?.socket !== socket) return;
    lost();
    tell(lane, { type: "cancel", id });
  };
  socket.on("readable", look);
  socket.once("close", left);
  lane.passing = {
    socket,
    id,
    stopWatching: () => {
      socket.off("readable", look);
      socket.off("close", left);
    },
  };
  try {
    child.send(
      {
        type: "request",
        id,
        request,
        rest: rest.toString("base64"),
      } satisfies TerminalContextLaneCommand,
      socket,
      { keepOpen: true },
      (error) => {
        if (error === null || error === undefined) return;
        if (lane.child !== child || lane.passing?.socket !== socket) return;
        lost();
        socket.destroy();
      },
    );
    return true;
  } catch {
    lane.passing.stopWatching();
    socket.resume();
    return false;
  }
}

/**
 * The lane holds its own copy of the connection: closes this process's copy, then tells the lane,
 * which answers `A` only after that. A client commits only after `A`, so nothing this process
 * holds can read its commit. Bytes a client sent before `A` and this copy read go to the lane.
 */
function releaseConnection(lane: Lane): number {
  if (lane.passing === null) return 0;
  const { socket, id, stopWatching } = lane.passing;
  lane.passing = null;
  stopWatching();
  const read = socket.read() as Buffer | null;
  socket.destroy();
  tell(lane, { type: "released", id, rest: read === null ? "" : read.toString("base64") });
  lane.owesTime = true;
  return read === null ? 0 : read.length;
}

/**
 * The lane died before it held the connection it was being passed: this process's copy is the
 * last, and closing it lets the client fall back before committing.
 */
function abandonConnection(lane: Lane): void {
  const passing = lane.passing;
  lane.passing = null;
  passing?.stopWatching();
  passing?.socket.destroy();
}

/**
 * The lane failed: before any request reached it, or by crashing on the hook it ran. Replacing it
 * at once would hand it the next hook to lose, so the next overflow starts it, and not before a
 * wait that doubles while it keeps failing.
 */
function failLane(lane: Lane, now: number): void {
  lane.wanted = false;
  lane.notBefore = now + lane.failureWait;
  lane.failureWait = Math.min(lane.failureWait * 2, LAST_FAILURE_WAIT_MILLISECONDS);
}

/**
 * What a lane's exit means. `finished`: the stopping server told it to finish, so it neither
 * retired nor exited on its own. `retired`: it loaded, ran, and went unused, so an earlier failure
 * of this lane is behind it. `replaced`: it served, then exited with the overrun code to drop
 * abandoned work, so a fresh one takes its place without making hooks wait. Anything else failed.
 */
function terminalContextLaneClose(
  lane: Lane,
  code: number | null,
  finishing: boolean,
): "finished" | "retired" | "replaced" | "failed" {
  if (finishing) return "finished";
  if (!lane.wanted) return "retired";
  return lane.served && code === TERMINAL_CONTEXT_OVERRUN_EXIT_CODE ? "replaced" : "failed";
}

/**
 * Starts lanes on demand. A request goes to the lowest-numbered free lane. A request that finds
 * no lane free is not handed on, and starts the next lane for the hooks after it. A burst starts
 * one process at a time: while a lane an overflow started is loading, further overflows start none.
 * A lane is told to finish once no request reached it for `idleMilliseconds`.
 *
 * A lane that exits with the overrun code after a request reached it did so by design, after work
 * a deadline abandoned, so a fresh one takes its place at once, and a lane loading that way stops
 * no overflow from starting another. Any other exit is a failure: before any request reached the
 * lane, or with another code, as after a crash on the hook it ran. A lane that failed waits for
 * the next overflow, and for 200 milliseconds first, doubling up to a minute while it keeps
 * failing. The wait starts over once the lane serves a request to its end or retires unused.
 */
export function startTerminalContextLanes(input: {
  /** Starts lane `number`'s process, with an IPC channel. */
  start: (number: number) => ChildProcess;
  count?: number;
  idleMilliseconds?: number;
  onMessage?: (number: number, message: TerminalContextLaneMessage) => void;
  onStart?: (number: number) => void;
  /** Notes a released connection and how many bytes this process read from it after passing it. */
  onRelease?: (number: number, bytesRead: number) => void;
  onExit?: (number: number, exit: TerminalContextLaneExit) => void;
  /** A lane exited holding a hook whose time never arrived: count it as untimed. */
  onTimeLost?: (number: number) => void;
  now?: () => number;
}): TerminalContextLaneSet {
  const now = input.now ?? (() => Date.now());
  const idleMilliseconds = input.idleMilliseconds ?? TERMINAL_CONTEXT_LANE_IDLE_MILLISECONDS;
  let finishing = false;
  let finished: (() => void) | null = null;
  /** Names each passed connection, so a late answer about an earlier one is told apart. */
  let passes = 0;
  const questions = terminalContextHoldingQuestions();
  const lanes = Array.from({ length: input.count ?? TERMINAL_CONTEXT_LANE_COUNT }, (_, index) =>
    stoppedLane(index + FIRST_LANE_NUMBER),
  );
  const allExited = () => lanes.every((lane) => lane.child === null);
  const disarm = (lane: Lane) => {
    if (lane.retire !== null) clearTimeout(lane.retire);
    lane.retire = null;
  };
  /** Counts the lane as unused from now. */
  const arm = (lane: Lane) => {
    disarm(lane);
    if (!lane.wanted || finishing) return;
    lane.retire = setTimeout(() => {
      lane.retire = null;
      if (lane.busy !== null || lane.child === null) return;
      // Told to finish, it takes nothing more; the next overflow starts a fresh one.
      Object.assign(lane, { wanted: false, ready: false });
      tell(lane, { type: "finish" });
    }, idleMilliseconds);
    lane.retire.unref();
  };

  const launch = (lane: Lane, overflowStart: boolean) => {
    const child = input.start(lane.number);
    Object.assign(lane, {
      child,
      ready: false,
      busy: null,
      served: false,
      owesTime: false,
      overflowStart,
    });
    input.onStart?.(lane.number);
    child.on("error", () => undefined);
    child.on("message", (value: unknown) => {
      const message = parseTerminalContextLaneMessage(value);
      if (lane.child !== child || message === null) return;
      if (message.type === "ready") {
        // A lane told to finish before it was ready stays out of service.
        Object.assign(lane, { ready: lane.wanted, overflowStart: false });
        arm(lane);
      } else if (message.type === "idle") {
        // It served a request to its end: an earlier failure of this lane is behind it.
        Object.assign(lane, { busy: null, failureWait: FIRST_FAILURE_WAIT_MILLISECONDS });
        arm(lane);
      } else if (message.type === "holding") {
        questions.answer(message.query, message.report);
        return;
      } else if (message.type === "received") {
        // An answer for a connection this process already gave up names another one.
        if (lane.passing?.id !== message.id) return;
        const bytesRead = releaseConnection(lane);
        input.onRelease?.(lane.number, bytesRead);
        return;
      } else if (message.type === "timed") lane.owesTime = false;
      input.onMessage?.(lane.number, message);
    });
    // `close` also follows a spawn that failed, which emits no `exit`.
    child.once("close", (code: number | null) => {
      if (lane.child !== child) return;
      const close = terminalContextLaneClose(lane, code, finishing);
      // Its channel is closed, so the time of the hook it held will not come.
      if (lane.owesTime) input.onTimeLost?.(lane.number);
      lane.owesTime = false;
      disarm(lane);
      abandonConnection(lane);
      Object.assign(lane, { child: null, ready: false, busy: null, overflowStart: false });
      if (close === "finished") {
        if (allExited()) finished?.();
        return;
      }
      input.onExit?.(lane.number, close === "retired" ? "retired" : "exited");
      if (close === "retired") lane.failureWait = FIRST_FAILURE_WAIT_MILLISECONDS;
      else if (close === "replaced") launch(lane, false);
      else failLane(lane, now());
    });
  };

  /**
   * No lane is free: starts the next lane, unless an overflow already started one that is still
   * loading, so a burst starts one process, not one per declined hook. A lane that is only waiting
   * out a failure, or restarting after it served, is no reason to hold another lane back.
   */
  const overflow = () => {
    if (lanes.some((lane) => lane.child !== null && lane.overflowStart)) return;
    const next = lanes.find(
      (lane) => !lane.wanted && lane.child === null && now() >= lane.notBefore,
    );
    if (next === undefined) return;
    next.wanted = true;
    launch(next, true);
  };

  return {
    hand(socket, request, rest) {
      if (finishing) return false;
      const lane = lanes.find((each) => each.ready && each.busy === null && each.child?.connected);
      if (lane === undefined) {
        overflow();
        return false;
      }
      Object.assign(lane, { busy: { kind: request.kind, at: now() }, served: true });
      disarm(lane);
      const free = () => {
        lane.passing?.stopWatching();
        Object.assign(lane, { busy: null, passing: null });
        arm(lane);
      };
      passes += 1;
      if (passConnection(lane, socket, passes, request, rest, free)) return true;
      free();
      return false;
    },
    busy: () => lanes.some((lane) => lane.busy !== null),
    owedTimes: () => lanes.filter((lane) => lane.owesTime).length,
    slots: () => terminalContextLaneSlots(lanes, now(), questions, askHolding),
    finish() {
      finishing = true;
      for (const lane of lanes) {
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

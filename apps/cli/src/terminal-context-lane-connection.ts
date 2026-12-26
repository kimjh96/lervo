// ADR-0677: how the context server passes a hook's connection to a lane. Both processes hold a copy
// of the connection for a moment, and this module decides which copy reads, answers, and closes.
// Which lane takes a hook, and when a lane starts or stops, belongs to terminal-context-lanes.ts.
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";

import type { TerminalContextLaneCommand } from "./terminal-context-lane-protocol.js";
import type { TerminalContextRequest } from "./terminal-context-request.js";

/** What passing a connection needs of a lane: its process, and the connection on its way there. */
export interface TerminalContextLaneConnection {
  child: ChildProcess | null;
  /** The server's copy of the connection it passed, until the lane says it holds its own. */
  passing: { socket: Socket; id: number; stopWatching: () => void } | null;
}

/** Tells a lane something; one whose channel already closed finishes and exits on its own. */
export function tell(
  lane: TerminalContextLaneConnection,
  command: TerminalContextLaneCommand,
): void {
  try {
    if (lane.child?.connected === true) lane.child.send(command);
  } catch {
    // Nothing to tell: the lane exits when its channel closes.
  }
}

/**
 * Passes a request and its connection to `lane`, keeping this process's copy until the lane says
 * it received its own. Node otherwise keeps reading the passed handle here until the lane
 * acknowledges it, and drops what it reads: a client's commit byte among it. False when nothing
 * could be sent. `lost` runs when the connection never reached the lane, or its client left before
 * the lane held it: nothing will answer it, so this copy is closed too.
 */
export function passConnection(
  lane: TerminalContextLaneConnection,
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
export function releaseConnection(lane: TerminalContextLaneConnection): number {
  if (lane.passing === null) return 0;
  const { socket, id, stopWatching } = lane.passing;
  lane.passing = null;
  stopWatching();
  const read = socket.read() as Buffer | null;
  socket.destroy();
  tell(lane, { type: "released", id, rest: read === null ? "" : read.toString("base64") });
  return read === null ? 0 : read.length;
}

/**
 * The lane died before it held the connection it was being passed: this process's copy is the
 * last, and closing it lets the client fall back before committing.
 */
export function abandonConnection(lane: TerminalContextLaneConnection): void {
  const passing = lane.passing;
  lane.passing = null;
  passing?.stopWatching();
  passing?.socket.destroy();
}

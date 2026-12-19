// ADR-0677: one lane of the context server. The server that owns the socket checked the request
// and passes its connection here; the lane answers `A`, runs the hook once the client commits, and
// tells the server when it holds nothing any more. It serves one request at a time, so the
// session values it applies and the work a deadline abandoned stay its own.
import type { Socket } from "node:net";

import type {
  TerminalContextLaneCommand,
  TerminalContextLaneMessage,
} from "./terminal-context-lane-protocol.js";
import type { TerminalContextRequest } from "./terminal-context-request.js";
import {
  serveAcceptedTerminalContext,
  type TerminalContextRunner,
  type TerminalContextServing,
} from "./terminal-context-serving.js";
import { parkedTerminalWorkSettled } from "./terminal-parked-work.js";

/** How long an overrun's exit waits for the lane's last messages to be written. */
const LANE_EXIT_WRITE_WAIT_MILLISECONDS = 1_000;

/**
 * The lane's side of its IPC channel: `process` in a lane process. `send` always gets a callback:
 * without one, Node reports a closed channel as an `error` event, which ends a process that does
 * not listen for it.
 */
export interface TerminalContextLaneChannel {
  send(message: TerminalContextLaneMessage, callback: (error: Error | null) => void): unknown;
  on(event: "message", listener: (message: unknown, socket?: unknown) => void): unknown;
  on(event: "error" | "disconnect", listener: () => void): unknown;
}

export interface TerminalContextLane {
  busy(): boolean;
  /** Resolves once the request the lane holds, if any, drained, and its parked work ended. */
  finish(): Promise<void>;
}

/**
 * Serves the requests the server passes over `channel`. A server that exits takes the channel
 * with it. The lane then tells nobody, and still finishes the hook it holds and that hook's
 * records: a committed client gets its answer. Only a connection it had not yet answered `A` on
 * is dropped, so that client falls back.
 */
export function serveTerminalContextLane(input: {
  channel: TerminalContextLaneChannel;
  runner: Omit<TerminalContextRunner, "onTimed" | "onOutcome">;
  /** The server asked the lane to finish. */
  onFinish: () => void;
}): TerminalContextLane {
  let busy = false;
  /**
   * The lane gave a hook up at its run limit and exits once its messages are written. Until then
   * a hook that settles late frees no slot: the lane says no `idle` and takes no request, so no
   * client commits to a process about to exit.
   */
  let exiting = false;
  let idle: (() => void) | null = null;
  /** A connection the server passed, until the server says it closed its own copy. */
  let passed: { id: number; socket: Socket; request: TerminalContextRequest; rest: Buffer } | null =
    null;
  // Messages the channel has not written yet, and who waits until none is left.
  let unwritten = 0;
  const written: (() => void)[] = [];
  const wrote = () => {
    unwritten -= 1;
    if (unwritten === 0) for (const resume of written.splice(0)) resume();
  };
  /**
   * The request the lane served last, from the server's release; it says itself whether it still
   * holds anything (ADR-0816).
   */
  let serving: TerminalContextServing | null = null;
  const send = (message: TerminalContextLaneMessage, failed?: () => void) => {
    unwritten += 1;
    try {
      input.channel.send(message, (error) => {
        wrote();
        if (error !== null && error !== undefined) failed?.();
      });
    } catch {
      wrote();
      failed?.();
    }
  };
  // An overrun exits the lane at once, which loses a message not yet written, such as the overrun
  // hook's time; a written one waits in the channel for the server. The wait is bounded, so a
  // channel that takes nothing never keeps the lane from exiting.
  const allWritten = () =>
    unwritten === 0
      ? Promise.resolve()
      : new Promise<void>((resume) => {
          written.push(resume);
          setTimeout(resume, LANE_EXIT_WRITE_WAIT_MILLISECONDS).unref();
        });
  // The server holds no copy of the passed connection any more: answer `A` and serve it. Only
  // from here can the client commit, so no other process reads its commit.
  const serve = (late: Buffer) => {
    if (passed === null) return;
    const { socket, request, rest } = passed;
    passed = null;
    serving = serveAcceptedTerminalContext(
      socket,
      request,
      late.length === 0 ? rest : Buffer.concat([rest, late]),
      {
        ...input.runner,
        onOverrun: (reason, kind, running) => {
          exiting = true;
          void allWritten().then(() => input.runner.onOverrun?.(reason, kind, running));
        },
        onTimed: (kind, milliseconds, clientMilliseconds) =>
          send(
            clientMilliseconds === undefined
              ? { type: "timed", kind, milliseconds }
              : { type: "timed", kind, milliseconds, clientMilliseconds },
          ),
        onOutcome: (outcome, served) => {
          if (outcome !== "served" || served === undefined) return;
          send(
            served.launcher === undefined
              ? { type: "served", kind: served.kind }
              : { type: "served", kind: served.kind, launcher: served.launcher },
          );
        },
      },
      (overran) => {
        busy = false;
        // A lane about to exit takes nothing more; the server frees it when it closes. Until then
        // its request still says what it holds (ADR-0816).
        if (!overran && !exiting) send({ type: "idle" });
        idle?.();
      },
    );
    socket.resume();
  };
  // The lane wrote no `A` for this connection, so its client has not committed: closing it lets
  // the client fall back. The lane is free again without a word to the server, which either gave
  // the connection up itself or is gone.
  const drop = () => {
    if (passed === null) return;
    passed.socket.destroy();
    passed = null;
    busy = false;
    idle?.();
  };
  // The channel closed while the server still held its copy of the connection, as when the server
  // exits after its own overrun. Whether that copy is closed yet is not this lane's to know.
  input.channel.on("error", drop);
  input.channel.on("disconnect", drop);
  input.channel.on("message", (value, socket) => {
    const command = value as TerminalContextLaneCommand | null;
    if (command?.type === "finish") return input.onFinish();
    if (command?.type === "released") {
      if (passed?.id === command.id) serve(Buffer.from(command.rest, "base64"));
      return;
    }
    if (command?.type === "cancel") {
      if (passed?.id === command.id) drop();
      return;
    }
    // A busy decline asks what this lane holds (ADR-0816): a connection the server has not
    // released yet runs nothing here.
    if (command?.type === "holding") {
      const report =
        passed === null ? (serving?.held() ?? null) : { phase: "handoff" as const, work: [] };
      send({ type: "holding", query: command.query, report });
      return;
    }
    if (command?.type !== "request" || socket === undefined) return;
    const connection = socket as Socket;
    // The server hands a lane one request at a time; anything else is no request it can serve. A
    // lane about to exit serves none: closing the connection before `A` lets its client fall back.
    if (busy || exiting) return connection.destroy();
    busy = true;
    passed = {
      id: command.id,
      socket: connection,
      request: command.request,
      rest: Buffer.from(command.rest, "base64"),
    };
    send({ type: "received", id: command.id }, drop);
  });
  send({ type: "ready" });
  return {
    busy: () => busy,
    // A Stop's answer that waits for its judgment holds no slot, but ends with the lane (ADR-0799).
    finish: () =>
      (busy ? new Promise<void>((resolveIdle) => (idle = resolveIdle)) : Promise.resolve()).then(
        parkedTerminalWorkSettled,
      ),
  };
}

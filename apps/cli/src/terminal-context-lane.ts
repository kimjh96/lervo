// ADR-0677: one lane of the context server. The server that owns the socket checked the request
// and hands its connection here; the lane answers `A`, runs the hook once the client commits, and
// tells the server when it holds nothing any more. It serves one request at a time, so the
// session values it applies and the work a deadline abandoned stay its own.
import type { Socket } from "node:net";

import type {
  TerminalContextLaneCommand,
  TerminalContextLaneMessage,
} from "./terminal-context-lanes.js";
import {
  serveAcceptedTerminalContext,
  type TerminalContextRunner,
} from "./terminal-context-server.js";

/** The lane's side of its IPC channel: `process` in a lane process. */
export interface TerminalContextLaneChannel {
  send(message: TerminalContextLaneMessage): void;
  on(event: "message", listener: (message: unknown, socket?: unknown) => void): void;
}

export interface TerminalContextLane {
  busy(): boolean;
  /** Resolves once the request the lane holds, if any, has answered and drained. */
  finish(): Promise<void>;
}

export function serveTerminalContextLane(input: {
  channel: TerminalContextLaneChannel;
  runner: Omit<TerminalContextRunner, "onAnswered" | "onOutcome">;
  /** The server asked the lane to finish. */
  onFinish: () => void;
}): TerminalContextLane {
  let busy = false;
  let idle: (() => void) | null = null;
  const send = (message: TerminalContextLaneMessage) => {
    try {
      input.channel.send(message);
    } catch {
      // The server is gone; this lane finishes and exits when its channel disconnects.
    }
  };
  input.channel.on("message", (value, socket) => {
    const command = value as TerminalContextLaneCommand | null;
    if (command?.type === "finish") return input.onFinish();
    if (command?.type !== "request" || socket === undefined) return;
    const connection = socket as Socket;
    // The server hands a lane one request at a time; anything else is no request it can serve.
    if (busy) return connection.destroy();
    busy = true;
    serveAcceptedTerminalContext(
      connection,
      command.request,
      Buffer.from(command.rest, "base64"),
      {
        ...input.runner,
        onAnswered: (kind, milliseconds) => send({ type: "answered", kind, milliseconds }),
        onOutcome: (outcome, request) => {
          if (outcome !== "served" || request === undefined) return;
          send(
            request.launcher === undefined
              ? { type: "served", kind: request.kind }
              : { type: "served", kind: request.kind, launcher: request.launcher },
          );
        },
      },
      (overran) => {
        busy = false;
        // A lane about to exit takes nothing more; the server frees it when it closes.
        if (!overran) send({ type: "idle" });
        idle?.();
      },
    );
    connection.resume();
  });
  send({ type: "ready" });
  return {
    busy: () => busy,
    finish: () =>
      busy ? new Promise<void>((resolveIdle) => (idle = resolveIdle)) : Promise.resolve(),
  };
}

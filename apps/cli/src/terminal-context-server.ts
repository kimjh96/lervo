// ADR-0562 section 4, resident context socket (resident-context-socket.md): the host's context
// server answers a prompt, Stop, or claim hook over a Unix socket with exactly what the in-process
// hook would print. The launcher is the client. Nothing here runs before the client commits with
// `G`, so a turn is recorded once: either here, or by the client's in-process fallback, never both.
import { createServer, type Server, type Socket } from "node:net";
import { chmodSync, renameSync, rmSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";

import {
  effectiveTerminalContextEnvironment,
  parseTerminalContextRequest,
  TERMINAL_CONTEXT_ENVIRONMENT,
  terminalContextEnvironment,
  type TerminalContextDecline,
  type TerminalContextKind,
  type TerminalContextRequest,
} from "./terminal-context-request.js";
import {
  terminalContextDeclineSlots,
  type TerminalContextLaneSlot,
} from "./terminal-context-holding.js";
import {
  serveAcceptedTerminalContext,
  type TerminalContextRunner,
  type TerminalContextServing,
} from "./terminal-context-serving.js";
import {
  terminalContextWaitingPrompts,
  type TerminalContextArrival,
} from "./terminal-context-waiting-prompts.js";
import { parkedTerminalWorkSettled } from "./terminal-parked-work.js";

const MAXIMUM_LINE_BYTES = 256 * 1024;
const REQUEST_READ_MILLISECONDS = 1000;
/** Only this user may connect: a request carries prompt text (resident-context-socket.md). */
const SOCKET_MODE = 0o600;

export interface TerminalContextServer {
  readonly ready: Promise<void>;
  close(): Promise<void>;
  /**
   * Stops accepting and removes the socket at once, then resolves when the hook in flight, if any,
   * has answered and drained. A Stop that a restart cut off would lose its decision and leave its
   * records half written, which an in-process hook never risks from a Lervo upgrade.
   */
  finish(): Promise<void>;
  /** Removes the socket now, only if it is still the one this server bound. */
  releaseSocket(): void;
  /** Whether a request holds the server itself now, from its acceptance until it drained. */
  busy(): boolean;
}

/**
 * Notes a `busy` decline of a hook of `kind` at epoch milliseconds `at` with what held each slot
 * (ADR-0816), the server's own first: its request, taken at the decline, then each lane's, which
 * arrives once every busy lane answered or its wait ended, up to a second later.
 */
export type TerminalContextBusyDeclineListener = (
  kind: TerminalContextKind,
  slots: readonly TerminalContextLaneSlot[],
  at: number,
) => void;

/**
 * Lanes take the requests that arrive while the server itself serves one (ADR-0677). Each lane is
 * a process that serves one request at a time, so a long Stop or prompt in the server no longer
 * turns the next session's hook away.
 */
export interface TerminalContextLanes {
  /** Hands the connection and the bytes after its request line on; false when no lane is free. */
  hand(socket: Socket, request: TerminalContextRequest, rest: Buffer): boolean;
  busy(): boolean;
  /** `freed` runs whenever a lane may take a request again: it loaded, or its hook ended. */
  onFree(freed: () => void): void;
  /** Each lane's state now; a busy lane's phase and work once it answered or its wait ended. */
  slots(): Promise<TerminalContextLaneSlot[]>;
  /** Lets every lane finish the hook it holds, then resolves once they all exited. */
  finish(): Promise<void>;
}

/**
 * Reads a connection's request line, once: `line` gets it with the bytes that came after it, and
 * `tooLarge` runs instead when it passes the bound. A connection that sends no whole line in time
 * is closed. The accepted request's own reader takes every later byte.
 */
function readRequestLine(
  socket: Socket,
  read: { line: (line: Buffer, rest: Buffer) => void; tooLarge: () => void },
): void {
  let buffered: Buffer | null = Buffer.alloc(0);
  const timer = setTimeout(() => socket.destroy(), REQUEST_READ_MILLISECONDS);
  socket.on("error", () => undefined);
  socket.on("close", () => clearTimeout(timer));
  const take = (chunk: Buffer) => {
    if (buffered === null) return;
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf(0x0a);
    if (end === -1) {
      if (buffered.length > MAXIMUM_LINE_BYTES) {
        clearTimeout(timer);
        buffered = null;
        read.tooLarge();
      }
      return;
    }
    clearTimeout(timer);
    const whole = buffered;
    buffered = null;
    socket.off("data", take);
    if (end > MAXIMUM_LINE_BYTES) return read.tooLarge();
    read.line(whole.subarray(0, end), whole.subarray(end + 1));
  };
  socket.on("data", take);
}

/**
 * Listens on `socketPath`, checks each request, and serves one request at a time itself. With
 * `lanes`, a request that arrives while the server holds one goes to a free lane. With no slot
 * free, a prompt waits a moment for one, because declining it costs its turn the prepared context;
 * any other hook is declined at once and runs in its own process.
 */
export function startTerminalContextServer(
  input: {
    socketPath: string;
    /** Whether the follower that started this server is gone; it then never takes the socket name. */
    orphaned?: () => boolean;
    runtimeHash: string;
    environment: NodeJS.ProcessEnv;
    lanes?: TerminalContextLanes;
    onBusyDecline?: TerminalContextBusyDeclineListener;
    /** The server itself, not a lane, took a hook, and counts as busy. */
    onTaken?: () => void;
  } & TerminalContextRunner,
): TerminalContextServer {
  const own = effectiveTerminalContextEnvironment(terminalContextEnvironment(input.environment));
  let busy = false;
  /** The request the server itself serves, while `busy`. */
  let serving: TerminalContextServing | null = null;
  let idle: (() => void) | null = null;
  const connections = new Set<Socket>();
  /** Connections the server answered with `A`: their client may already count as committed. */
  const acceptedConnections = new Set<Socket>();
  const server: Server = createServer((socket) => {
    connections.add(socket);
    socket.once("close", () => {
      connections.delete(socket);
      acceptedConnections.delete(socket);
    });
    serve(socket);
  });

  function decline(socket: Socket, reason: TerminalContextDecline) {
    input.onOutcome?.(reason);
    socket.end(`${JSON.stringify({ declined: reason })}\n`);
  }

  /** Declines a hook no slot could take, and notes what held each slot (ADR-0816). */
  function declineBusy(socket: Socket, kind: TerminalContextKind) {
    decline(socket, "busy");
    const listener = input.onBusyDecline;
    if (listener === undefined) return;
    const at = input.now();
    const server = serving?.holding() ?? null;
    void (input.lanes?.slots() ?? Promise.resolve([])).then((lanes) =>
      listener(kind, terminalContextDeclineSlots(server, lanes), at),
    );
  }

  function serveHere({ socket, request, rest }: TerminalContextArrival) {
    busy = true;
    input.onTaken?.();
    acceptedConnections.add(socket);
    serving = serveAcceptedTerminalContext(socket, request, rest, input, () => {
      busy = false;
      serving = null;
      idle?.();
      waiting.slotFreed();
    });
  }

  /** Gives the request to the server itself or to a free lane; false when every slot is held. */
  function place(arrival: TerminalContextArrival): boolean {
    if (!busy) {
      serveHere(arrival);
      return true;
    }
    if (input.lanes === undefined) return false;
    // A lane owns the connection from here; this process keeps no copy of it.
    connections.delete(arrival.socket);
    if (input.lanes.hand(arrival.socket, arrival.request, arrival.rest)) return true;
    connections.add(arrival.socket);
    return false;
  }

  const waiting = terminalContextWaitingPrompts({
    place,
    expired: ({ socket, request }) => declineBusy(socket, request.kind),
    now: input.now,
  });
  input.lanes?.onFree(waiting.slotFreed);

  function accept(arrival: TerminalContextArrival) {
    if (place(arrival)) return;
    if (arrival.request.kind === "prompt") waiting.wait(arrival);
    else declineBusy(arrival.socket, arrival.request.kind);
  }

  function serve(socket: Socket) {
    readRequestLine(socket, {
      tooLarge: () => decline(socket, "request_too_large"),
      line(line, rest) {
        const parsed = parseTerminalContextRequest(line.toString("utf8"));
        if (parsed === null) return decline(socket, "invalid_request");
        if (parsed.runtime !== input.runtimeHash) return decline(socket, "runtime_mismatch");
        const theirs = effectiveTerminalContextEnvironment(parsed.environment);
        if (TERMINAL_CONTEXT_ENVIRONMENT.some((name) => theirs[name] !== own[name]))
          return decline(socket, "environment_mismatch");
        accept({ socket, request: parsed, rest });
      },
    });
  }

  const { ready, releaseSocket } = bindTerminalContextSocket(
    server,
    input.socketPath,
    input.orphaned ?? (() => false),
  );
  return {
    ready,
    releaseSocket,
    busy: () => busy,
    finish: () => {
      server.close();
      releaseSocket();
      // A client counts itself committed once it read `A`, before its `G` arrives, so an accepted
      // connection is kept until it commits or its commit wait ends; any other has nothing to finish.
      for (const socket of connections) if (!acceptedConnections.has(socket)) socket.destroy();
      const drained = busy
        ? new Promise<void>((resolveIdle) => (idle = resolveIdle))
        : Promise.resolve();
      // Parked work holds no slot but ends with the process: answers waiting for a judgment too.
      return Promise.all([drained, input.lanes?.finish()])
        .then(parkedTerminalWorkSettled)
        .then(() => undefined);
    },
    // Closing never waits on a request in flight: its client prints an empty context.
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        for (const socket of connections) socket.destroy();
      }).then(releaseSocket),
  };
}

/**
 * Gives the server the socket name, and removes that name only while it is still this server's.
 *
 * The server listens under a name of its own and then moves that socket onto the shared name.
 * Closing a listener unlinks the name it listened under, whoever holds it by then, so a server that
 * listened under the shared name would take the next server's socket away when it ends. An orphaned
 * server leaves the shared name alone: the next follower's server may already hold it.
 */
function bindTerminalContextSocket(server: Server, socketPath: string, orphaned: () => boolean) {
  let bound: { dev: number; ino: number } | null = null;
  const owned = () => {
    try {
      const current = statSync(socketPath);
      return bound !== null && current.dev === bound.dev && current.ino === bound.ino;
    } catch {
      return false;
    }
  };
  const ownPath = `${socketPath}.${process.pid}`;
  const ready = (async () => {
    // Left by a process that had this ID before and was killed between listening and the move.
    await rm(ownPath, { force: true });
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(ownPath, () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    // Nothing may run between the look at the parent and the move, so these are synchronous.
    if (orphaned()) return;
    chmodSync(ownPath, SOCKET_MODE);
    const listening = statSync(ownPath);
    // Only the follower that holds the host lock starts a server, so a socket replaced here
    // belongs to no server that is still wanted.
    renameSync(ownPath, socketPath);
    bound = { dev: listening.dev, ino: listening.ino };
  })();
  const releaseSocket = () => {
    // Another server may have taken the name since; only this server's socket is removed.
    if (owned()) rmSync(socketPath, { force: true });
  };
  return { ready, releaseSocket };
}

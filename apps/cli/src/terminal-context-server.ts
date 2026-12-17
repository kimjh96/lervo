// ADR-0562 section 4, resident context socket (resident-context-socket.md): the host's context
// server answers a prompt, Stop, or claim hook over a Unix socket with exactly what the in-process
// hook would print. The launcher is the client. Nothing here runs before the client commits with
// `G`, so a turn is recorded once: either here, or by the client's in-process fallback, never both.
import { createServer, type Server, type Socket } from "node:net";
import { rmSync, statSync } from "node:fs";
import { chmod, rm, stat } from "node:fs/promises";

import {
  effectiveTerminalContextEnvironment,
  parseTerminalContextRequest,
  TERMINAL_CONTEXT_ENVIRONMENT,
  terminalContextEnvironment,
  type TerminalContextAnswer,
  type TerminalContextDecline,
  type TerminalContextKind,
  type TerminalContextRequest,
} from "./terminal-context-request.js";
import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import { answerLater, failedRunAnswer } from "./terminal-context-answers.js";
import { holdEventLoopWatch } from "./terminal-event-loop-stalls.js";
import { parkedTerminalWorkSettled } from "./terminal-parked-work.js";

const MAXIMUM_LINE_BYTES = 256 * 1024;
const REQUEST_READ_MILLISECONDS = 1000;
/**
 * Generous on purpose: a client that leaves closes the socket anyway, and a stalled event loop
 * must not drop a `G` that already arrived, which would lose a committed prompt.
 */
const COMMIT_WAIT_MILLISECONDS = 10_000;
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
 * Why a process exits after a served hook instead of serving the next: work the hook left running,
 * its stages' own or work a deadline abandoned, did not settle within the drain wait
 * (`undrained`), the work after it drained left work running (`left_running`), it failed
 * (`failed`), or it did not settle within the run limit (`run_limit`).
 */
export type TerminalContextOverrunReason = "undrained" | "left_running" | "failed" | "run_limit";

/**
 * A run that could not start because work already running in the process, named in `running`,
 * did not end in time. The hook fails, and the process exits naming that work.
 */
export class TerminalContextRunBlocked extends Error {
  constructor(readonly running: readonly TerminalWorkName[]) {
    super(`The hook waited for ${running.join(", ")} that did not end in time.`);
  }
}

/** What serving an accepted request needs; a lane worker passes the same (ADR-0677). */
export interface TerminalContextRunner {
  run: (request: TerminalContextRequest) => Promise<TerminalContextAnswer>;
  /** The wall clock in epoch milliseconds, which a request's `startedAt` is read against. */
  now: () => number;
  /**
   * The process must exit, for `reason`, after the hook of `kind`, which left the work named in
   * `running` still running: `hook` while the hook itself or its records still ran, none after
   * work after the drain, and, after a failed hook, only the work that kept it from starting.
   */
  onOverrun?: (
    reason: TerminalContextOverrunReason,
    kind: TerminalContextKind,
    running: readonly TerminalWorkName[],
  ) => void;
  /** How long a hook of a kind and its drain may take before the process exits. */
  runLimitMs?: (kind: TerminalContextKind) => number;
  /**
   * How long the work after the drain may take, timed on its own: its own waits are bounded, and
   * a hook that used most of `runLimitMs` must not be ended for the time alone while it runs.
   */
  afterDrainLimitMs?: number;
  /**
   * Notes, once for each request this process took, how long the provider waited for it: from the
   * client's start until its first answer left, a failed run's included, or until its connection
   * closed unanswered; the records after an early answer are excluded (ADR-0636). Null when the
   * whole time is unknown: the client left before committing and ran the hook itself, it sent no
   * start, or the clock ran back past it.
   */
  onTimed?: (kind: TerminalContextKind, milliseconds: number | null) => void;
  /** Notes each request's outcome, so a canary can read whether prompts were served. */
  onOutcome?: (
    outcome: "served" | TerminalContextDecline,
    request?: Pick<TerminalContextRequest, "kind" | "launcher">,
  ) => void;
}

/**
 * Lanes take the requests that arrive while the server itself serves one (ADR-0677). Each lane is
 * a process that serves one request at a time, so a long Stop or prompt in the server no longer
 * turns the next session's hook away.
 */
export interface TerminalContextLanes {
  /** Hands the connection and the bytes after its request line on; false when no lane is free. */
  hand(socket: Socket, request: TerminalContextRequest, rest: Buffer): boolean;
  busy(): boolean;
  /** Lets every lane finish the hook it holds, then resolves once they all exited. */
  finish(): Promise<void>;
}

/**
 * Serves a request that passed every check: answers `A`, runs the hook once the client commits
 * with `G`, answers, and drains. `settled` runs once, when nothing of the request remains: after
 * a client that left before committing, or once the run drained. It says whether the process must
 * exit, in which case `onOverrun` follows at once. After a run that left work running past its
 * drain, failed, or has not settled within `runLimitMs`, `onOverrun` lets the caller exit, so
 * abandoned work never runs into the next request.
 */
export function serveAcceptedTerminalContext(
  socket: Socket,
  request: TerminalContextRequest,
  rest: Buffer,
  input: TerminalContextRunner,
  settled: (overran: boolean) => void,
): void {
  let committed = false;
  let done = false;
  let timed = false;
  const settle = (overran = false) => {
    if (done) return;
    done = true;
    settled(overran);
  };
  // The provider waited from the client's start until now; unknown when the client ran the hook
  // itself instead, or when the clock gives no time since its start.
  const time = (served: boolean) => {
    if (timed) return;
    timed = true;
    const whole = request.startedAt === undefined ? -1 : input.now() - request.startedAt;
    input.onTimed?.(request.kind, served && whole >= 0 ? whole : null);
  };
  // A lane gets the connection a moment after the server accepted it; a client that left
  // meanwhile abandoned its request, and its close will not be seen again.
  if (socket.destroyed) {
    time(false);
    return settle();
  }
  const commitTimer = setTimeout(() => socket.destroy(), COMMIT_WAIT_MILLISECONDS);
  socket.on("error", () => undefined);
  socket.on("close", () => {
    clearTimeout(commitTimer);
    // A committed client waited until its connection closed unanswered; one that left before
    // committing ran the hook itself.
    time(committed);
    // A client that left before committing abandons its request: nothing ran for it.
    if (!committed) settle();
  });
  socket.on("data", (chunk: Buffer) => {
    if (!committed) commit(chunk);
  });
  socket.write("A");
  if (rest.length > 0) commit(rest);

  function commit(chunk: Buffer) {
    if (chunk[0] !== 0x47 /* G */) return socket.destroy();
    committed = true;
    clearTimeout(commitTimer);
    input.onOutcome?.("served", request);
    const committedAt = performance.now();
    const current = request;
    // The stall watch looks while this request runs or drains, and an overrun's exit line below
    // reads it; an idle process arms no timer (ADR-0602).
    const releaseWatch = holdEventLoopWatch();
    // What the run left running, once it answered; until then, the hook itself.
    let running = (): readonly TerminalWorkName[] => ["hook"];
    // The caller exits at an overrun, which closes a connection still unanswered without a `close`
    // this process sees: the client waited until now, so the request is timed here.
    const overrun = (reason: TerminalContextOverrunReason, work: readonly TerminalWorkName[]) => {
      time(true);
      input.onOverrun?.(reason, current.kind, work);
    };
    // A run that never settles would keep the server busy forever; the caller exits instead.
    let watchdog = setTimeout(
      () => overrun("run_limit", running()),
      input.runLimitMs?.(current.kind) ?? 30_000,
    );
    void input
      .run(current)
      .then(
        async (answer) => {
          running = answer.running ?? (() => []);
          const relayed = answer.pending === true && current.relay === true;
          const respond = (stdout: string) => {
            const line = `${JSON.stringify({
              ok: true,
              stdout,
              stderr: answer.stderr,
              exitCode: answer.exitCode,
              launches: answer.launches ?? [],
              ...(relayed ? { pending: true } : {}),
            })}\n`;
            if (!socket.destroyed) {
              if (relayed) socket.write(line);
              else socket.end(line);
            }
            time(true);
          };
          if (answer.later === undefined) respond(answer.stdout);
          else
            answerLater(
              socket,
              current,
              answer.later,
              respond,
              committedAt + (input.runLimitMs?.(current.kind) ?? 30_000),
            );
          const drained = (await answer.drain?.()) ?? true;
          // The relay that holds the connection now starts what the records asked for.
          if (relayed && !socket.destroyed)
            socket.end(`${JSON.stringify({ launches: answer.laterLaunches?.() ?? [] })}\n`);
          if (!drained) return "undrained" as const;
          if (answer.afterDrain === undefined) return null;
          clearTimeout(watchdog);
          running = () => [];
          watchdog = setTimeout(
            () => overrun("run_limit", running()),
            input.afterDrainLimitMs ?? 10_000,
          );
          return (await answer.afterDrain().catch(() => true)) === false
            ? ("left_running" as const)
            : null;
        },
        (error: unknown) => {
          if (!socket.destroyed) socket.end(failedRunAnswer(current.kind));
          // The provider waited for this answer too, as long as for a hook that ran.
          time(true);
          const blocked = error instanceof TerminalContextRunBlocked ? error.running : [];
          running = () => blocked;
          return "failed" as const;
        },
      )
      .then((reason) => {
        clearTimeout(watchdog);
        settle(reason !== null);
        if (reason !== null) overrun(reason, reason === "left_running" ? [] : running());
        releaseWatch();
      });
  }
}

/**
 * Listens on `socketPath`, checks each request, and serves one request at a time itself. With
 * `lanes`, a request that arrives while the server holds one goes to a free lane instead of being
 * declined.
 */
export function startTerminalContextServer(
  input: {
    socketPath: string;
    runtimeHash: string;
    environment: NodeJS.ProcessEnv;
    lanes?: TerminalContextLanes;
  } & TerminalContextRunner,
): TerminalContextServer {
  let bound: { dev: number; ino: number } | null = null;
  const own = effectiveTerminalContextEnvironment(terminalContextEnvironment(input.environment));
  let busy = false;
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

  function accept(socket: Socket, request: TerminalContextRequest, rest: Buffer) {
    if (busy) {
      if (input.lanes === undefined) return decline(socket, "busy");
      // A lane owns the connection from here; this process keeps no copy of it.
      connections.delete(socket);
      if (input.lanes.hand(socket, request, rest)) return;
      connections.add(socket);
      return decline(socket, "busy");
    }
    busy = true;
    acceptedConnections.add(socket);
    serveAcceptedTerminalContext(socket, request, rest, input, () => {
      busy = false;
      idle?.();
    });
  }

  function serve(socket: Socket) {
    let buffered: Buffer | null = Buffer.alloc(0);
    const readTimer = setTimeout(() => socket.destroy(), REQUEST_READ_MILLISECONDS);
    socket.on("error", () => undefined);
    socket.on("close", () => clearTimeout(readTimer));
    const read = (chunk: Buffer) => {
      if (buffered === null) return;
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(0x0a);
      if (end === -1) {
        if (buffered.length > MAXIMUM_LINE_BYTES) {
          clearTimeout(readTimer);
          buffered = null;
          decline(socket, "request_too_large");
        }
        return;
      }
      clearTimeout(readTimer);
      const line = buffered;
      buffered = null;
      // The accepted request's own reader takes every later byte.
      socket.off("data", read);
      if (end > MAXIMUM_LINE_BYTES) return decline(socket, "request_too_large");
      const parsed = parseTerminalContextRequest(line.subarray(0, end).toString("utf8"));
      if (parsed === null) return decline(socket, "invalid_request");
      if (parsed.runtime !== input.runtimeHash) return decline(socket, "runtime_mismatch");
      const theirs = effectiveTerminalContextEnvironment(parsed.environment);
      if (TERMINAL_CONTEXT_ENVIRONMENT.some((name) => theirs[name] !== own[name]))
        return decline(socket, "environment_mismatch");
      accept(socket, parsed, line.subarray(end + 1));
    };
    socket.on("data", read);
  }

  const owned = (path: string) => {
    try {
      const current = statSync(path);
      return bound !== null && current.dev === bound.dev && current.ino === bound.ino;
    } catch {
      return false;
    }
  };
  const ready = (async () => {
    // Only the follower that holds the host lock starts a server, and one whose follower died
    // exits when its parent disconnects, so a socket left here belongs to no live server.
    await rm(input.socketPath, { force: true });
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(input.socketPath, () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    await chmod(input.socketPath, 0o600);
    const listening = await stat(input.socketPath);
    bound = { dev: listening.dev, ino: listening.ino };
  })();

  const releaseSocket = () => {
    // Another server may have bound the name since; only this server's socket is removed.
    if (owned(input.socketPath)) rmSync(input.socketPath, { force: true });
  };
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

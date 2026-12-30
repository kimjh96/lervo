// ADR-0562 section 4, resident context socket (resident-context-socket.md): serving one request a
// context process accepted. The server (terminal-context-server.ts) and each lane
// (terminal-context-lane.ts) run this the same way: answer `A`, wait for the client's `G`, run the
// hook, answer, drain its records, and say when the process must exit so abandoned work never runs
// into the next request. It also says what the request holds, for a busy decline (ADR-0816).
import type { Socket } from "node:net";

import type {
  TerminalContextAnswer,
  TerminalContextDecline,
  TerminalContextKind,
  TerminalContextRequest,
} from "./terminal-context-request.js";
import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type {
  TerminalContextHolding,
  TerminalContextPhase,
  TerminalContextPhaseReport,
} from "./terminal-context-holding.js";
import type { TerminalHookStages } from "./terminal-hook-stage-times.js";
import { answerLater, failedRunAnswer } from "./terminal-context-answers.js";
import { holdEventLoopWatch } from "./terminal-event-loop-stalls.js";

/**
 * Generous on purpose: a client that leaves closes the socket anyway, and a stalled event loop
 * must not drop a `G` that already arrived, which would lose a committed prompt.
 */
const COMMIT_WAIT_MILLISECONDS = 10_000;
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
  /**
   * Waits, after the client committed, until the process may run the hook, and rejects with
   * `TerminalContextRunBlocked` when it may not. The wait is the request's, not the hook's: it
   * counts in neither the client's part nor the hook's run. None means the hook runs at once.
   */
  admit?: () => Promise<void>;
  /** `awaited` says whether the client that asked still holds its connection; without it, it does. */
  run: (request: TerminalContextRequest, awaited?: () => boolean) => Promise<TerminalContextAnswer>;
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
   * start, or the clock ran back past it. With a known time, `clientMilliseconds` is the part
   * the client spent before it connected, as its request's `elapsed` says, at most the whole.
   * With an answer, `runMilliseconds` is the hook's run, from its admission until that answer
   * left, at most the rest; the remainder is the wait for the connection, a lane, and admission.
   * With that run, `stages` says where it went, when the answer does.
   */
  onTimed?: (
    kind: TerminalContextKind,
    milliseconds: number | null,
    clientMilliseconds?: number,
    runMilliseconds?: number,
    stages?: TerminalHookStages,
  ) => void;
  /** Notes each request's outcome, so a canary can read whether prompts were served. */
  onOutcome?: (
    outcome: "served" | TerminalContextDecline,
    request?: Pick<TerminalContextRequest, "kind" | "launcher">,
  ) => void;
}

/** A request being served, from its acceptance until it settled. */
export interface TerminalContextServing {
  /**
   * Its phase and the work still running, empty while nothing runs for it; `null` once it settled
   * without an overrun. A request that overran holds its process until the process exits.
   */
  held(): TerminalContextPhaseReport | null;
  /** What `held` says, with the request's kind and the time since its acceptance. */
  holding(): TerminalContextHolding | null;
}

/**
 * Where an accepted request is and what runs for it, from its acceptance until it settled, so a
 * busy decline can say what holds the slot (ADR-0816).
 */
class ServingProgress implements TerminalContextServing {
  phase: TerminalContextPhase = "commit_wait";
  /** What the run left running, once it answered; until then, the hook itself. */
  running = (): readonly TerminalWorkName[] => ["hook"];
  settled = false;
  /** Why the process must exit after this request, from its first overrun. */
  overran: TerminalContextOverrunReason | null = null;
  private readonly acceptedAt = performance.now();

  constructor(private readonly kind: TerminalContextKind) {}

  held(): TerminalContextPhaseReport | null {
    if (this.settled && this.overran === null) return null;
    if (this.phase === "commit_wait") return { phase: this.phase, work: [] };
    // Work after the drain that did not end is running, and has no name to give.
    if (this.overran === "left_running") return { phase: this.phase, work: null };
    return { phase: this.phase, work: [...this.running()].sort() };
  }

  holding(): TerminalContextHolding | null {
    const held = this.held();
    if (held === null) return null;
    const heldMilliseconds = Math.round(performance.now() - this.acceptedAt);
    return { kind: this.kind, heldMilliseconds, ...held };
  }
}

/**
 * Serves a request that passed every check: answers `A`, runs the hook once the client commits
 * with `G`, answers, and drains. `settled` runs once, when nothing of the request remains: after
 * a client that left before committing, or once the run drained. It says whether the process must
 * exit, in which case `onOverrun` follows at once. After a run that left work running past its
 * drain, failed, or has not settled within `runLimitMs`, `onOverrun` lets the caller exit, so
 * abandoned work never runs into the next request. The returned handle says what the request
 * holds, for a busy decline (ADR-0816).
 */
export function serveAcceptedTerminalContext(
  socket: Socket,
  request: TerminalContextRequest,
  rest: Buffer,
  input: TerminalContextRunner,
  settled: (overran: boolean) => void,
): TerminalContextServing {
  let committed = false;
  let timed = false;
  const serving = new ServingProgress(request.kind);
  const settle = (overran = false) => {
    if (serving.settled) return;
    serving.settled = true;
    settled(overran);
  };
  // The provider waited from the client's start until now; unknown when the client ran the hook
  // itself instead, or when the clock gives no time since its start. `ranAt` is when the hook's
  // run started on this process's clock; an answer that left after it gives the run's time.
  const time = (served: boolean, ranAt?: number, stages?: TerminalHookStages) => {
    if (timed) return;
    timed = true;
    const whole = request.startedAt === undefined ? -1 : input.now() - request.startedAt;
    if (!served || whole < 0) return input.onTimed?.(request.kind, null);
    // The client's part is on its own clock: one ahead of the host's never exceeds the whole.
    const client = Math.min(request.elapsed, whole);
    if (ranAt === undefined) return input.onTimed?.(request.kind, whole, client);
    const run = Math.min(performance.now() - ranAt, whole - client);
    if (stages === undefined) return input.onTimed?.(request.kind, whole, client, run);
    input.onTimed?.(request.kind, whole, client, run, stages);
  };
  // A lane gets the connection a moment after the server accepted it; a client that left
  // meanwhile abandoned its request, and its close will not be seen again.
  if (socket.destroyed) {
    time(false);
    settle();
    return serving;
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
  return serving;

  function commit(chunk: Buffer) {
    if (chunk[0] !== 0x47 /* G */) return socket.destroy();
    committed = true;
    serving.phase = "hook";
    clearTimeout(commitTimer);
    input.onOutcome?.("served", request);
    const committedAt = performance.now();
    const current = request;
    // The stall watch looks while this request runs or drains, and an overrun's exit line below
    // reads it; an idle process arms no timer (ADR-0602).
    const releaseWatch = holdEventLoopWatch();
    // The caller exits at an overrun, which closes a connection still unanswered without a `close`
    // this process sees: the client waited until now, so the request is timed here.
    const overrun = (reason: TerminalContextOverrunReason, work: readonly TerminalWorkName[]) => {
      serving.overran ??= reason;
      time(true);
      input.onOverrun?.(reason, current.kind, work);
    };
    // A run that never settles would keep the server busy forever; the caller exits instead.
    let watchdog = setTimeout(
      () => overrun("run_limit", serving.running()),
      input.runLimitMs?.(current.kind) ?? 30_000,
    );
    // Set once admitted: a hook refused admission never ran, so its answer has no run time.
    let ranAt: number | undefined;
    void (input.admit?.() ?? Promise.resolve())
      .then(() => {
        ranAt = performance.now();
        return input.run(current, () => !socket.destroyed);
      })
      .then(
        async (answer) => {
          serving.running = answer.running ?? (() => []);
          serving.phase = "records";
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
            time(true, ranAt, answer.stages);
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
          serving.running = () => [];
          serving.phase = "after_drain";
          watchdog = setTimeout(
            () => overrun("run_limit", serving.running()),
            input.afterDrainLimitMs ?? 10_000,
          );
          return (await answer.afterDrain().catch(() => true)) === false
            ? ("left_running" as const)
            : null;
        },
        (error: unknown) => {
          if (!socket.destroyed) socket.end(failedRunAnswer(current.kind));
          // The provider waited for this answer too, as long as for a hook that ran.
          time(true, ranAt);
          const blocked = error instanceof TerminalContextRunBlocked ? error.running : [];
          serving.running = () => blocked;
          return "failed" as const;
        },
      )
      .then((reason) => {
        clearTimeout(watchdog);
        settle(reason !== null);
        if (reason !== null) overrun(reason, reason === "left_running" ? [] : serving.running());
        releaseWatch();
      });
  }
}

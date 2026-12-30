// One hook the context server or a lane serves (resident-context-socket.md): it runs the hook as
// the in-process path would, with the session's values applied, hands its launches to the answer,
// and reports work a deadline left running, so the process can drain it or exit before the next.
import { measureProcessCost, type ProcessCostSoFar } from "@lervo/repository-knowledge";

import { handOffDetachedLaunches, type DetachedLaunch } from "./detached-knowledge-worker.js";
import { watchAbandonedTerminalWork, type TerminalWorkName } from "./terminal-abandoned-work.js";
import { runTerminalHookCommand } from "./terminal-hook-command.js";
import { openTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { terminalContextRunLimitMs } from "./terminal-hook-budget.js";
import { logTerminalContextLateError, servedHookErrors } from "./terminal-context-late-error.js";
import type { TerminalContextAnswer, TerminalContextRequest } from "./terminal-context-request.js";
import { TOOL_HOOK_KIND } from "./performance-targets.js";
import { terminalHookStages, type TerminalHookStages } from "./terminal-hook-stage-times.js";
import { applyTerminalContextSessionEnvironment } from "./terminal-context-session.js";
import type { TerminalHookDelivery } from "./terminal-hook-delivery.js";
import {
  createTerminalStageObservation,
  type CreateTerminalStageObservation,
  type TerminalStageObservationPort,
} from "./terminal-stage-observation.js";

/**
 * The stage observation the in-process hook uses, also collecting each stage's own work and every
 * piece of work a deadline abandoned. A stage that fails or reaches its deadline settles its
 * measurement, and a degraded answer goes out, while sibling stages' work may still run; the
 * server waits for that work before the next request.
 */
function trackingStageWork(delivery: () => TerminalHookDelivery): {
  create: CreateTerminalStageObservation;
  /** Counts `pending`, named `name`, as work to wait for until it settles. */
  track: (pending: Promise<unknown>, name: TerminalWorkName) => void;
  /** Whether all of it settled within `milliseconds`. */
  drain: (milliseconds: number) => Promise<boolean>;
  /** The names of the work still running, each once. */
  running: () => readonly TerminalWorkName[];
} {
  const work = new Map<Promise<unknown>, TerminalWorkName>();
  const track = (pending: Promise<unknown>, name: TerminalWorkName) => {
    work.set(pending, name);
    void pending.then(
      () => work.delete(pending),
      () => work.delete(pending),
    );
  };
  return {
    track,
    drain: async (milliseconds) => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<false>((done) => {
        timer = setTimeout(() => done(false), milliseconds);
      });
      const settled = (async () => {
        while (work.size > 0) await Promise.allSettled([...work.keys()]);
        return true as const;
      })();
      try {
        return await Promise.race([settled, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    running: () => [...new Set(work.values())].sort(),
    create: (digest) => {
      const port = createTerminalStageObservation(digest);
      // Everything else, deadlines and settling included, comes from the hook's own observation.
      const observed = Object.create(port) as TerminalStageObservationPort;
      observed.delivery = delivery;
      observed.trackWork = track;
      return observed;
    },
  };
}

/**
 * Measures a tool hook's run by step; only a tool hook has a target, so any other runs unmeasured.
 * The first read stands: it is made as the answer is ready, and the records after an early answer
 * are no part of what the provider waited for.
 */
function toolHookSteps({ kind, args }: Pick<TerminalContextRequest, "kind" | "args">): {
  run: (hook: () => Promise<number>) => Promise<number>;
  read: () => TerminalHookStages | undefined;
} {
  let costSoFar: (() => ProcessCostSoFar) | undefined;
  let stages: TerminalHookStages | undefined;
  return {
    run: async (hook) => {
      if (kind !== TOOL_HOOK_KIND) return hook();
      const { value } = await measureProcessCost((soFar) => {
        costSoFar = soFar;
        return hook();
      });
      return value;
    },
    read: () => {
      if (costSoFar !== undefined) stages ??= terminalHookStages(args, costSoFar());
      return stages;
    },
  };
}

type ServedHookPhase = "running" | "recording" | "finished";

/**
 * The launches a hook asks for, kept for its client. Only a client that sends its session starts
 * launches; an older one ignores them, so its hook starts them here, as before. After an early
 * answer (ADR-0636) the hook's records continue: a relaying client receives their launches (`later`)
 * on a second line, and otherwise they start here too, with the session's values applied. A launch
 * asked for after the hook finished, by work a deadline abandoned, fails as a failed launch does.
 */
function launchesForClient(
  request: TerminalContextRequest,
  phase: () => ServedHookPhase,
): { launches: DetachedLaunch[]; later: DetachedLaunch[] } {
  const launches: DetachedLaunch[] = [];
  const later: DetachedLaunch[] = [];
  if (request.session !== undefined)
    handOffDetachedLaunches((launch) => {
      if (phase() === "finished") return false;
      if (phase() === "recording") {
        if (request.relay !== true) return null;
        later.push(launch);
        return true;
      }
      launches.push(launch);
      return true;
    });
  return { launches, later };
}

export async function runServedTerminalHook(
  request: TerminalContextRequest,
  awaited: () => boolean = () => true,
  logLateError: typeof logTerminalContextLateError = logTerminalContextLateError,
): Promise<TerminalContextAnswer> {
  const startedAt = performance.now() - request.elapsed;
  // What the provider waited for, as the server's stats count it; known only after an early answer.
  let answerMilliseconds: number | undefined;
  const observation = trackingStageWork(() =>
    answerMilliseconds === undefined
      ? { channel: "context_server" }
      : { channel: "context_server", answerMilliseconds },
  );
  let stdout = "";
  const errors = servedHookErrors((message) => logLateError(request.kind, message));
  // Both last until the hook's leftover work drained: the server serves nothing else meanwhile.
  const restoreEnvironment = applyTerminalContextSessionEnvironment(request.session);
  // The server's own mask keeps its socket private; the hook's files get the session's mode.
  const ownMask = request.umask === undefined ? null : process.umask(request.umask);
  let phase: ServedHookPhase = "running";
  const { launches, later } = launchesForClient(request, () => phase);
  // Work a deadline gives up on keeps running; the drain waits for it as for a stage's own.
  watchAbandonedTerminalWork(observation.track);
  const settle = () => {
    watchAbandonedTerminalWork(null);
    handOffDetachedLaunches(null);
    if (ownMask !== null) process.umask(ownMask);
    restoreEnvironment();
  };
  let early!: (stdout: string) => void;
  const answeredEarly = new Promise<string>((resolve) => (early = resolve));
  // ADR-0799: the answer a `Stop` handed while it waits for its turn judgment; the first wins.
  let handed: Promise<string> | undefined;
  const steps = toolHookSteps(request);
  const answered = (text: string): void => {
    steps.read();
    answerMilliseconds = Math.min(600_000, Math.round(performance.now() - startedAt));
    if (phase === "running") phase = "recording";
    early(text);
  };
  const hook = () =>
    runTerminalHookCommand(
      request.args,
      {
        cwd: request.cwd,
        stdout: (message) => {
          stdout += message;
        },
        stderr: errors.write,
        stdin: async () => request.input,
        awaited,
        answer: (message) => {
          if (handed !== undefined) return;
          handed = Promise.resolve(message);
          // A ready answer is timed as it goes out; one that waits for its judgment, once it is in.
          if (typeof message === "string") answered(message);
          else void handed.then(answered, () => undefined);
        },
      },
      { createTerminalStageObservation: observation.create, openTurnJudgmentAsk },
      startedAt,
    );
  const run = steps.run(hook).finally(() => {
    phase = "finished";
  });
  // A run that fails after an early answer is observed by the drain; this branch must not
  // surface it as an unhandled rejection.
  const finishedRun = run.then((exitCode) => ({ exitCode }));
  finishedRun.catch(() => undefined);
  let first: { exitCode: number } | { early: string };
  try {
    first = await Promise.race([
      finishedRun,
      answeredEarly.then((message) => ({ early: message })),
    ]);
  } catch (error) {
    settle();
    throw error;
  }
  const stderr = errors.takeForAnswer();
  // What is still running: the tracked work, and the hook itself until its records finished.
  const running = (): readonly TerminalWorkName[] =>
    phase === "finished"
      ? observation.running()
      : [...new Set<TerminalWorkName>([...observation.running(), "hook"])].sort();
  // Work a failed or late stage left running, or a deadline abandoned, gets a moment to settle.
  // Only work still running then makes the process exit. How long the hook took says nothing about
  // it: a slow hook whose work all finished left nothing behind.
  const drainStages = async () => {
    try {
      // Up to the hook's run limit, which the server's watchdog also enforces. Waiting holds this
      // process busy while a lane takes the next hooks; exiting replaces it with a cold process. A
      // fixed two seconds replaced it whenever the host stalled and abandoned work ended a few
      // seconds late (ADR-0734).
      return await observation.drain(terminalContextRunLimitMs(request.kind));
    } finally {
      settle();
    }
  };
  const stages = steps.read();
  const where = stages === undefined ? {} : { stages };
  if ("exitCode" in first)
    return {
      stdout,
      stderr,
      exitCode: first.exitCode,
      ...where,
      launches: [...launches],
      // The hook ended with its answer still waiting for its turn judgment: the slot drains and
      // frees, and the answer follows once the judgment is in (ADR-0799).
      ...(handed === undefined ? {} : { later: handed }),
      drain: drainStages,
      running,
    };
  // Answered before its records: the server stays busy until they finish, then drains.
  return {
    stdout: first.early,
    stderr,
    exitCode: 0,
    ...where,
    launches: [...launches],
    pending: true,
    laterLaunches: () => [...later],
    running,
    drain: async () => {
      const finished = await run.then(
        () => true,
        () => false,
      );
      const drained = await drainStages();
      return finished && drained;
    },
  };
}

// The hook runtime's `context-server` mode: the host's context server process. It runs the same
// verified runtime the launcher would load, so a served hook and an in-process one run the same code
// by construction.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { handOffDetachedLaunches, type DetachedLaunch } from "./detached-knowledge-worker.js";
import { TERMINAL_HOOK_BUDGET_MS } from "./terminal-hook-budget.js";
import { runTerminalHookCommand } from "./terminal-hook-command.js";
import {
  TERMINAL_CONTEXT_OVERRUN_EXIT_CODE,
  TERMINAL_CONTEXT_SERVER_READY,
  TERMINAL_CONTEXT_SOCKET_NAME,
  type TerminalContextAnswer,
  type TerminalContextRequest,
} from "./terminal-context-request.js";
import { startTerminalContextServer } from "./terminal-context-server.js";
import {
  serveTerminalContextLane,
  type TerminalContextLane,
  type TerminalContextLaneChannel,
} from "./terminal-context-lane.js";
import {
  startTerminalContextLanes,
  TERMINAL_CONTEXT_LANE_COUNT,
  TERMINAL_CONTEXT_LANE_FLAG,
} from "./terminal-context-lanes.js";
import { applyTerminalContextSessionEnvironment } from "./terminal-context-session.js";
import { terminalContextStats } from "./terminal-context-stats.js";
import { terminalContextWarmth, type TerminalContextWarmth } from "./terminal-context-warmth.js";
import { keepTerminalCachedBase } from "./terminal-cached-base.js";
import type { TerminalHookDelivery } from "./terminal-hook-delivery.js";
import {
  createTerminalStageObservation,
  type CreateTerminalStageObservation,
  type TerminalStageObservationPort,
} from "./terminal-stage-observation.js";

/** How long the server waits for work a prompt left running before it restarts instead. */
const DRAIN_MILLISECONDS = 250;

/** Past this share of the budget, the hook's deadlines fired and abandoned work may still run. */
const OVERRUN_MILLISECONDS = TERMINAL_HOOK_BUDGET_MS / 2;

/**
 * The stage observation the in-process hook uses, also collecting each stage's own work. A stage
 * that fails or reaches its deadline settles its measurement, and a degraded answer goes out, while
 * sibling stages' work may still run; the server waits for that work before the next request.
 */
function trackingStageWork(delivery: () => TerminalHookDelivery): {
  create: CreateTerminalStageObservation;
  /** Whether all of it settled within `milliseconds`. */
  drain: (milliseconds: number) => Promise<boolean>;
} {
  const work = new Set<Promise<unknown>>();
  return {
    drain: async (milliseconds) => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<false>((done) => {
        timer = setTimeout(() => done(false), milliseconds);
      });
      const settled = (async () => {
        while (work.size > 0) await Promise.allSettled([...work]);
        return true as const;
      })();
      try {
        return await Promise.race([settled, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
    create: (digest) => {
      const port = createTerminalStageObservation(digest);
      // Everything else, deadlines and settling included, comes from the hook's own observation.
      const observed = Object.create(port) as TerminalStageObservationPort;
      observed.delivery = delivery;
      observed.trackWork = (pending) => {
        work.add(pending);
        void pending.then(
          () => work.delete(pending),
          () => work.delete(pending),
        );
      };
      return observed;
    },
  };
}

async function runtimeHash(entry: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(resolve(dirname(entry), "runtime-v2.json"), "utf8"),
  ) as {
    contentHash?: unknown;
  };
  if (typeof manifest.contentHash !== "string") throw new Error("Runtime manifest is unreadable.");
  return manifest.contentHash;
}

export async function runServedTerminalHook(
  request: TerminalContextRequest,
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
  let stderr = "";
  const launches: DetachedLaunch[] = [];
  // Both last until the hook's leftover work drained: the server serves nothing else meanwhile.
  const restoreEnvironment = applyTerminalContextSessionEnvironment(request.session);
  // The server's own mask keeps its socket private; the hook's files get the session's mode.
  const ownMask = request.umask === undefined ? null : process.umask(request.umask);
  // Only a client that sends its session starts launches; an older one ignores them, so its hook
  // starts them here, as before. After an early answer (ADR-0636) the hook's records continue and a
  // launch they ask for starts here too, with the session's values applied. A launch asked for
  // after the hook finished, by work a deadline abandoned, fails as a failed launch does.
  let phase: "running" | "recording" | "finished" = "running";
  // A relaying client receives the records' launches on a second line; otherwise they start here.
  const later: DetachedLaunch[] = [];
  if (request.session !== undefined)
    handOffDetachedLaunches((launch) => {
      if (phase === "finished") return false;
      if (phase === "recording") {
        if (request.relay !== true) return null;
        later.push(launch);
        return true;
      }
      launches.push(launch);
      return true;
    });
  const settle = () => {
    handOffDetachedLaunches(null);
    if (ownMask !== null) process.umask(ownMask);
    restoreEnvironment();
  };
  let early!: (stdout: string) => void;
  const answeredEarly = new Promise<string>((resolve) => (early = resolve));
  const run = runTerminalHookCommand(
    request.args,
    {
      cwd: request.cwd,
      stdout: (message) => {
        stdout += message;
      },
      stderr: (message) => {
        stderr += message;
      },
      stdin: async () => request.input,
      answer: (message) => {
        answerMilliseconds = Math.min(600_000, Math.round(performance.now() - startedAt));
        phase = "recording";
        early(message);
      },
    },
    { createTerminalStageObservation: observation.create },
    startedAt,
  ).finally(() => {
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
  const overran = () => performance.now() - startedAt > OVERRUN_MILLISECONDS;
  // Work a failed or late stage left running gets a moment to settle. A server held busy for
  // longer would turn later hooks away; exiting instead lets the host start a fresh one, which it
  // does within a fraction of a second.
  const drainStages = async () => {
    try {
      return await observation.drain(DRAIN_MILLISECONDS);
    } finally {
      settle();
    }
  };
  if ("exitCode" in first)
    return {
      stdout,
      stderr,
      exitCode: first.exitCode,
      overran: overran(),
      launches: [...launches],
      drain: drainStages,
    };
  // Answered before its records: the server stays busy until they finish, then drains.
  return {
    stdout: first.early,
    stderr,
    exitCode: 0,
    overran: false,
    launches: [...launches],
    pending: true,
    laterLaunches: () => [...later],
    drain: async () => {
      const finished = await run.then(
        () => true,
        () => false,
      );
      const drained = await drainStages();
      return finished && drained && !overran();
    },
  };
}

/** What a served hook runs: the hook, then, after a prompt, keeping its checkout's base. */
function servedTerminalContextRun(
  store: string,
  warmth: TerminalContextWarmth,
): (request: TerminalContextRequest) => Promise<TerminalContextAnswer> {
  return async (request) => {
    // A tool call's hook is no prompt to come: it neither warms a checkout nor keeps its base.
    if (request.kind === "tool" || request.kind === "tool_end" || request.kind === "tool_failure")
      return runServedTerminalHook(request);
    warmth.served(request.cwd);
    const answer = await runServedTerminalHook(request);
    if (request.kind !== "prompt") return answer;
    // ADR-0645: a drained prompt records its checkout's cached-base deliveries and refreshes
    // its base, while its lane stays busy, so nothing else shares the process.
    return {
      ...answer,
      afterDrain: async () =>
        (
          await keepTerminalCachedBase({
            store,
            cwd: request.cwd,
            args: request.args,
            environment: request.environment,
          })
        ).settled,
    };
  };
}

/**
 * Stops at the first SIGTERM, SIGINT, or disconnect of the process's parent. A service manager
 * signals a whole process group and the follower signals again, so every later signal must leave
 * the first one's finish running, never cut the hook short.
 */
function onStopRequest(stop: () => void): void {
  let stopping = false;
  const once = () => {
    if (stopping) return;
    stopping = true;
    stop();
  };
  process.on("SIGTERM", once);
  process.on("SIGINT", once);
  // A server whose parent died must not outlive it and serve beside the next one.
  if (process.send !== undefined) process.once("disconnect", once);
}

/**
 * The runtime lives at `<store>/<runtime directory>/runtime-v2.mjs`. Working in the store keeps
 * the socket path within the platform's limit (about a hundred bytes) however deep the home
 * directory is. Served hooks use the request's directory, never this process's.
 */
function enterStore(entry: string): string {
  const store = dirname(dirname(entry));
  process.chdir(store);
  // The socket and the stats are created owner-only, with no window before their mode is set.
  process.umask(0o077);
  return store;
}

/**
 * Serves hooks until the process is stopped. The host's release follower supervises it: it
 * starts one while it holds the follower lock, restarts it when it exits, and replaces it when the
 * installed runtime changes. This process owns the socket, checks each request, and serves one
 * hook at a time itself, as lane 1. A hook that arrives meanwhile goes to a lane process, which
 * the server starts on demand (ADR-0677).
 */
export async function serveTerminalContext(entry: string): Promise<void> {
  const store = enterStore(entry);
  // A lane starts while this process may hold a session's values; it gets the server's own.
  const ownEnvironment = { ...process.env };
  let release = () => undefined as void;
  const hash = await runtimeHash(entry);
  const stats = terminalContextStats(hash, TERMINAL_CONTEXT_LANE_COUNT + 1, store);
  let busy = () => false;
  const warmth = terminalContextWarmth({ busy: () => busy() });
  const lanes = startTerminalContextLanes({
    start: (lane) =>
      spawn(process.execPath, [entry, "context-server", TERMINAL_CONTEXT_LANE_FLAG, String(lane)], {
        cwd: store,
        env: ownEnvironment,
        // A crash's trace reaches the host's log; a lane never writes a request there. The channel
        // carries requests and their connections, and lets a lane exit when this server dies.
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }),
    onMessage: (lane, message) => {
      if (message.type === "served") stats.outcome("served", { ...message, lane });
      else if (message.type === "answered") stats.answered(message.kind, message.milliseconds);
    },
    onStart: (lane) => stats.started(lane),
    onExit: (lane, exit) => stats.ended(lane, exit),
  });
  const server = startTerminalContextServer({
    socketPath: TERMINAL_CONTEXT_SOCKET_NAME,
    runtimeHash: hash,
    environment: process.env,
    lanes,
    onOutcome: (outcome, request) =>
      stats.outcome(outcome, request === undefined ? undefined : { ...request, lane: 1 }),
    onAnswered: stats.answered,
    run: servedTerminalContextRun(store, warmth),
    // Exit so the host starts a fresh server: abandoned work must not reach the next request. Its
    // lanes finish the hooks they hold and exit when their channel closes. The code tells the
    // supervisor that this exit followed served work, so it restarts the server without backing off.
    onOverrun: () => {
      release();
      process.exit(TERMINAL_CONTEXT_OVERRUN_EXIT_CODE);
    },
    runLimitMs: TERMINAL_HOOK_BUDGET_MS + 5000,
  });
  await server.ready;
  release = () => server.releaseSocket();
  busy = () => server.busy();
  // The supervisor counts an exit with the overrun code as by design only after this: a server
  // that exits before it listens failed, whatever its code. Sent with a callback, so a supervisor that is
  // gone cannot end this process through an `error` event.
  process.send?.({ type: TERMINAL_CONTEXT_SERVER_READY }, () => undefined);
  void warmth.start();
  // Stop accepting at once, and exit once the hook in flight here and in every lane answered and
  // drained; each process's own watchdog still bounds a hook that never settles.
  onStopRequest(() => {
    warmth.stop();
    void server
      .finish()
      .then(() => stats.flush())
      .then(() => process.exit(0));
  });
  // Keep serving: the listening socket holds the event loop open.
  await new Promise<never>(() => undefined);
}

/** One lane of the server: it runs the hooks the server hands it, one at a time. */
export async function serveTerminalContextLaneProcess(entry: string): Promise<void> {
  if (process.send === undefined) throw new Error("A context lane needs its server's channel.");
  const store = enterStore(entry);
  let served: TerminalContextLane | null = null;
  // Only the server remembers checkouts across restarts; a lane warms what it served.
  const warmth = terminalContextWarmth({
    busy: () => served?.busy() ?? false,
    remember: false,
  });
  let stopping = false;
  // Asked by the server, a signal, or the server's exit: finish the hook in flight, then exit.
  const stop = () => {
    if (stopping) return;
    stopping = true;
    warmth.stop();
    void (served?.finish() ?? Promise.resolve()).then(() => process.exit(0));
  };
  served = serveTerminalContextLane({
    channel: process as unknown as TerminalContextLaneChannel,
    runner: {
      run: servedTerminalContextRun(store, warmth),
      // Exit so the server starts a fresh lane: abandoned work must not reach the next request. The
      // code tells the server that this lane did not crash, so it replaces the lane at once.
      onOverrun: () => process.exit(TERMINAL_CONTEXT_OVERRUN_EXIT_CODE),
      runLimitMs: TERMINAL_HOOK_BUDGET_MS + 5000,
    },
    onFinish: stop,
  });
  onStopRequest(stop);
  void warmth.start();
  await new Promise<never>(() => undefined);
}

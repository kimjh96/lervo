// The hook runtime's `context-server` mode: the host's context server process. It runs the same
// verified runtime the launcher would load, so a served hook and an in-process one run the same code
// by construction.
import { writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";
import { dirname, resolve } from "node:path";

import { keepKnowledgeStores, type KnowledgeStoreKeeper } from "@lervo/project-storage";
import { watchOpenProcessCostScopes } from "@lervo/repository-knowledge";

import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import { terminalContextRunLimitMs } from "./terminal-hook-budget.js";
import {
  TERMINAL_CONTEXT_OVERRUN_EXIT_CODE,
  TERMINAL_CONTEXT_SERVER_READY,
  TERMINAL_CONTEXT_SOCKET_NAME,
  type TerminalContextKind,
} from "./terminal-context-request.js";
import { startTerminalContextProcess } from "./terminal-context-process.js";
import { startTerminalContextServer } from "./terminal-context-server.js";
import {
  TerminalContextRunBlocked,
  type TerminalContextOverrunReason,
  type TerminalContextRunner,
} from "./terminal-context-serving.js";
import {
  serveTerminalContextLane,
  type TerminalContextLane,
  type TerminalContextLaneChannel,
} from "./terminal-context-lane.js";
import {
  startTerminalContextLanes,
  TERMINAL_CONTEXT_LANE_COUNT,
} from "./terminal-context-lanes.js";
import { terminalContextExitLine } from "./terminal-context-exit-line.js";
import { TERMINAL_CONTEXT_SERVER_LANE } from "./terminal-context-holding.js";
import { runServedTerminalHook } from "./terminal-context-served-hook.js";
import { terminalContextStats } from "./terminal-context-stats.js";
import { TOOL_HOOK_KIND } from "./performance-targets.js";
import { terminalHookConditions } from "./terminal-hook-conditions.js";
import type { TerminalHookStages } from "./terminal-hook-stage-times.js";
import { TERMINAL_HOOK_TIMES_DIRECTORY } from "./terminal-hook-times-file.js";
import { terminalHookTimes } from "./terminal-hook-times.js";
import { terminalContextWarmth, type TerminalContextWarmth } from "./terminal-context-warmth.js";
import { keepTerminalCachedBase } from "./terminal-cached-base.js";
import { withKeptKnowledgeStores } from "./terminal-kept-knowledge-stores.js";

async function runtimeHash(entry: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(resolve(dirname(entry), "runtime-v2.json"), "utf8"),
  ) as {
    contentHash?: unknown;
  };
  if (typeof manifest.contentHash !== "string") throw new Error("Runtime manifest is unreadable.");
  return manifest.contentHash;
}

/**
 * What the warming server runs, and when it may: the hook runs once its warming ended. Warming
 * never runs beside a hook, which applies its session's values to the whole process. Past the wait
 * the hook is refused before it starts, so a tool hook's memory selection time never counts
 * warming's (ADR-0726, "Agent memory performance"). The wait is the request's: it counts in the
 * whole time, and in neither the client's part nor the hook's run. Admission and the run come
 * together, so a server that warms cannot take the run without the wait.
 */
export function servedTerminalContextWarmRunner(
  store: string,
  warmth: TerminalContextWarmth,
  stores: KnowledgeStoreKeeper,
): Required<Pick<TerminalContextRunner, "admit" | "run">> {
  return {
    admit: async () => {
      if (!(await warmth.beforeRequest())) throw new TerminalContextRunBlocked(["warming"]);
    },
    run: servedRun(store, warmth, stores),
  };
}

/**
 * What a lane runs: a served hook that warms nothing. A run that warms comes only with its
 * admission, from `servedTerminalContextWarmRunner`.
 */
export function servedTerminalContextRun(
  store: string,
  stores: KnowledgeStoreKeeper,
): TerminalContextRunner["run"] {
  return servedRun(store, null, stores);
}

/**
 * What a served hook runs: the hook, then, after a prompt, keeping its checkout's base. Only the
 * server warms the checkout it served last. The knowledge stores it opens stay open in `stores`.
 */
function servedRun(
  store: string,
  warmth: TerminalContextWarmth | null,
  stores: KnowledgeStoreKeeper,
): TerminalContextRunner["run"] {
  const runHook: typeof runServedTerminalHook = (request, awaited) =>
    withKeptKnowledgeStores(stores, () => runServedTerminalHook(request, awaited));
  return async (request, awaited) => {
    // A tool call's hook is no prompt to come: it neither warms a checkout nor keeps its base.
    if (request.kind !== "prompt" && request.kind !== "stop") return runHook(request, awaited);
    warmth?.served(request.cwd);
    const answer = await runHook(request, awaited);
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
 * Exits so a fresh process takes the next hook: abandoned work must not reach it. First it writes
 * one line to the host's log naming the lane, the reason, the hook's kind, the work it left
 * running, the scopes that work still waits in, and the event loop's recent stalls, and nothing of
 * the session, so a replacement can be explained later (resident-context-socket.md).
 */
function exitAfterOverrun(
  lane: number,
  reason: TerminalContextOverrunReason,
  kind: TerminalContextKind,
  running: readonly TerminalWorkName[],
): never {
  const line = terminalContextExitLine(lane, reason, kind, running);
  try {
    writeSync(2, `${JSON.stringify(line)}\n`);
  } catch {
    // A log that cannot be written never keeps the process from exiting.
  }
  process.exit(TERMINAL_CONTEXT_OVERRUN_EXIT_CODE);
}

/**
 * Whether the process that started this one is gone, as its channel tells. A process started without
 * a channel, as by hand, has no parent to follow.
 */
function orphaned(): boolean {
  return process.send !== undefined && !process.connected;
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
  // A server whose parent died must not outlive it and serve beside the next one. The parent can
  // die before this listens, and `disconnect` is told only once.
  process.once("disconnect", once);
  if (orphaned()) once();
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
  // For the process's life: an overrun's line names the scopes its work still waits in. The stalls
  // that held them are watched only while a request runs (terminal-context-server.ts).
  watchOpenProcessCostScopes();
  // A lane starts while this process may hold a session's values; it gets the server's own.
  const ownEnvironment = { ...process.env };
  let release = () => undefined as void;
  const hash = await runtimeHash(entry);
  const stats = terminalContextStats(hash, TERMINAL_CONTEXT_LANE_COUNT + 1, store);
  // The outside timer of whole hooks: no event records a hook's time (pli_75c638ec).
  const times = terminalHookTimes(resolve(store, TERMINAL_HOOK_TIMES_DIRECTORY), Date.now);
  const conditions = terminalHookConditions({
    held: () => [...(server.busy() ? [TERMINAL_CONTEXT_SERVER_LANE] : []), ...lanes.held()],
    readLoad: loadavg,
    readCores: availableParallelism,
  });
  const timed = (
    lane: number,
    kind: TerminalContextKind,
    milliseconds: number | null,
    clientMilliseconds?: number,
    runMilliseconds?: number,
    stages?: TerminalHookStages,
  ) => {
    if (milliseconds === null) return times.untimed();
    stats.answered(kind, milliseconds);
    // Only the kind with a target needs its misses explained. Its answer also always leaves while
    // it holds its lane; a Stop's may leave after another hook took it (ADR-0799).
    const around = kind === TOOL_HOOK_KIND ? conditions.at(lane) : undefined;
    times.answered(kind, milliseconds, clientMilliseconds, runMilliseconds, around, stages);
  };
  const stores = keepKnowledgeStores();
  let busy = () => false;
  const warmth = terminalContextWarmth({ busy: () => busy() });
  const lanes = startTerminalContextLanes({
    start: (lane) =>
      startTerminalContextProcess({ entry, lane }, { store, environment: ownEnvironment }),
    onMessage: (lane, message) => {
      if (message.type === "served") stats.outcome("served", { ...message, lane });
      else if (message.type === "timed")
        timed(
          lane,
          message.kind,
          message.milliseconds,
          message.clientMilliseconds,
          message.runMilliseconds,
          message.stages,
        );
    },
    onStart: (lane) => stats.started(lane),
    onExit: (lane, exit) => stats.ended(lane, exit),
    onTimeLost: () => times.untimed(),
    onTaken: conditions.taken,
  });
  const server = startTerminalContextServer({
    socketPath: TERMINAL_CONTEXT_SOCKET_NAME,
    orphaned,
    runtimeHash: hash,
    environment: process.env,
    lanes,
    onOutcome: (outcome, request) => {
      stats.outcome(
        outcome,
        request === undefined ? undefined : { ...request, lane: TERMINAL_CONTEXT_SERVER_LANE },
      );
      if (outcome !== "served") times.untimed();
    },
    onTimed: (...time) => timed(TERMINAL_CONTEXT_SERVER_LANE, ...time),
    onTaken: () => conditions.taken(TERMINAL_CONTEXT_SERVER_LANE),
    now: Date.now,
    onBusyDecline: (kind, slots, at) => stats.busyDecline(kind, slots, at),
    ...servedTerminalContextWarmRunner(store, warmth, stores),
    // Exit so the host starts a fresh server: abandoned work must not reach the next request. Its
    // lanes finish the hooks they hold and exit when their channel closes. The code tells the
    // supervisor that this exit followed served work, so it restarts the server without backing off.
    onOverrun: (reason, kind, running) => {
      release();
      // A lane still answers the hook it holds, but its time would reach a closed channel.
      for (let owed = lanes.owedTimes(); owed > 0; owed -= 1) times.untimed();
      // The exit waits for no write still in flight, the overrun hook's own count included.
      times.writeBeforeExit();
      stats.writeBeforeExit();
      exitAfterOverrun(1, reason, kind, running);
    },
    runLimitMs: terminalContextRunLimitMs,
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
      .then(() => Promise.all([stats.flush(), times.flush(), stores.close()]))
      .then(() => process.exit(0));
  });
  // Keep serving: the listening socket holds the event loop open.
  await new Promise<never>(() => undefined);
}

/**
 * One lane of the server: it runs the hooks the server hands it, one at a time. A lane warms
 * nothing: it only takes the hooks that overflow the server, which keeps the checkouts warm, and
 * it retires after five unused minutes, so warming it every minute only cost CPU and memory.
 */
export async function serveTerminalContextLaneProcess(entry: string, lane: number): Promise<void> {
  if (process.send === undefined) throw new Error("A context lane needs its server's channel.");
  const store = enterStore(entry);
  watchOpenProcessCostScopes();
  const stores = keepKnowledgeStores();
  let served: TerminalContextLane | null = null;
  let stopping = false;
  // Asked by the server, a signal, or the server's exit: finish the hook in flight, then exit.
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void (served?.finish() ?? Promise.resolve())
      .then(() => stores.close())
      .then(() => process.exit(0));
  };
  served = serveTerminalContextLane({
    channel: process as unknown as TerminalContextLaneChannel,
    runner: {
      run: servedTerminalContextRun(store, stores),
      now: Date.now,
      // Exit so the server starts a fresh lane: abandoned work must not reach the next request. The
      // code tells the server that this lane did not crash, so it replaces the lane at once.
      onOverrun: (reason, kind, running) => exitAfterOverrun(lane, reason, kind, running),
      runLimitMs: terminalContextRunLimitMs,
    },
    onFinish: stop,
  });
  onStopRequest(stop);
  await new Promise<never>(() => undefined);
}

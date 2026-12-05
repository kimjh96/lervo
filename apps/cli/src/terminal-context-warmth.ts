// Keeps the checkout the context server served last warm. A prompt right after the server
// started, or after a long idle on a host that paged the server out, otherwise pays for cold code,
// cold caches, and memory read back from swap: on 2026-11-26 the Mac's first prompt after a
// restart took 9.8 s, and an idle server took up to 2.2 s to accept a request.
import { readFile, rename, writeFile } from "node:fs/promises";

import { resolveTerminalRoots } from "./terminal-roots.js";
import { prepareTerminalPromptContext } from "./terminal-prompt-context.js";
import { createTerminalStageObservation } from "./terminal-stage-observation.js";

/** The checkout remembered across restarts, beside the socket. Its path only, owner-only. */
export const TERMINAL_CONTEXT_WARMTH_FILE = "context-warmth.json";
/**
 * Only the latest checkout is warmed: the code it warms is every checkout's. On 2026-12-05 a server
 * that warmed four at its start used about 3 s of CPU and 338 MB of footprint, one used 0.8 s and
 * 264 MB, and one that warmed none 0.3 s and 133 MB.
 */
const REMEMBERED = 1;
/** How often an idle server checks whether to warm its checkout. */
const WARM_INTERVAL_MS = 60_000;
/**
 * How long no request may have arrived before the server warms. Hooks come in bursts, and warming
 * beside them slows them enough to leave work running past their drain, which replaces the server.
 */
const QUIET_MS = 10_000;
/**
 * How long a request waits for warming in flight. One checkout's preparation takes about 0.8 s on
 * an idle host; warming that never ends must not hold every hook until its run limit.
 */
const WARMING_WAIT_MS = 5_000;
/** How long after its last request a checkout stays warm. */
const WARM_WINDOW_MS = 30 * 60_000;

export interface TerminalContextWarmth {
  /** Notes a served prompt's or Stop's checkout. */
  served(cwd: string): void;
  /** Resolves once every checkout noted so far is on disk; a failed write is not retried. */
  written(): Promise<void>;
  /**
   * Notes a request and resolves once no warming runs, or false when warming still runs after
   * the wait. A served hook applies its session's values to the whole process, so it never runs
   * beside warming.
   */
  beforeRequest(): Promise<boolean>;
  /** Warms the remembered checkout once requests have stopped for a while, and keeps it warm. */
  start(): Promise<void>;
  stop(): void;
}

/**
 * Prepares a prompt's context without recording anything, so its code and caches stay warm. Its
 * quality observation is not recorded either: no prompt asked for this context.
 */
async function warmCheckout(cwd: string): Promise<void> {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(cwd);
  await prepareTerminalPromptContext({
    root: evidenceRoot,
    executionRoot,
    prompt: "",
    provider: "claude",
    observationId: "tobs_contextwarmth",
    workspaceBinding: null,
    timing: createTerminalStageObservation(`sha256:${"0".repeat(64)}`),
    recordQuality: false,
  });
}

export function terminalContextWarmth(input: {
  /** Whether a request holds the server; warming never starts while one does. */
  busy: () => boolean;
  warm?: (cwd: string) => Promise<void>;
  file?: string;
  now?: () => number;
  intervalMs?: number;
  quietMs?: number;
  waitMs?: number;
}): TerminalContextWarmth {
  const warm = input.warm ?? warmCheckout;
  const file = input.file ?? TERMINAL_CONTEXT_WARMTH_FILE;
  const now = input.now ?? Date.now;
  const quietMs = input.quietMs ?? QUIET_MS;
  const recent = new Map<string, number>();
  // A server starts when one exited or an upgrade replaced it, both while hooks may keep coming.
  let lastRequest = now();
  let warming: Promise<void> | null = null;
  const timers: NodeJS.Timeout[] = [];
  let recheck: NodeJS.Timeout | null = null;
  let persisting = Promise.resolve();
  const persist = () => {
    const bytes = `${JSON.stringify({ schemaVersion: 1, checkouts: [...recent.keys()] })}\n`;
    persisting = persisting
      .then(async () => {
        await writeFile(`${file}.${process.pid}.tmp`, bytes, { mode: 0o600 });
        await rename(`${file}.${process.pid}.tmp`, file);
      })
      .catch(() => undefined);
  };
  /**
   * The first check runs the quiet time after the server listens. A timer can fire a millisecond
   * before the clock shows its delay; with no request since, that check alone runs again once the
   * quiet time has passed, instead of leaving a new server cold until the next minute's check.
   */
  const firstCheck = (requestAtStart: number) => {
    const waited = now() - lastRequest;
    if (lastRequest === requestAtStart && waited < quietMs && timers.length > 0) {
      recheck = setTimeout(() => {
        recheck = null;
        firstCheck(requestAtStart);
      }, quietMs - waited);
      recheck.unref();
      return;
    }
    void warmLatest();
  };
  const warmLatest = async () => {
    for (const [cwd, at] of recent) if (now() - at > WARM_WINDOW_MS) recent.delete(cwd);
    const latest = [...recent.keys()].at(-1);
    if (latest === undefined || warming !== null || input.busy()) return;
    if (now() - lastRequest < quietMs) return;
    warming = warm(latest)
      // A checkout that cannot be prepared now is simply not warm; its next prompt says why.
      .catch(() => undefined)
      .finally(() => {
        warming = null;
      });
    await warming;
  };
  return {
    served(cwd) {
      recent.delete(cwd);
      recent.set(cwd, now());
      while (recent.size > REMEMBERED) recent.delete(recent.keys().next().value!);
      persist();
    },
    written() {
      return persisting;
    },
    async beforeRequest() {
      lastRequest = now();
      if (warming === null) return true;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<false>((done) => {
        timer = setTimeout(() => done(false), input.waitMs ?? WARMING_WAIT_MS);
      });
      try {
        return await Promise.race([warming.then(() => true as const), late]);
      } finally {
        clearTimeout(timer);
      }
    },
    async start() {
      try {
        const value = JSON.parse(await readFile(file, "utf8")) as { checkouts?: unknown };
        if (Array.isArray(value.checkouts))
          for (const cwd of value.checkouts.slice(-REMEMBERED))
            if (typeof cwd === "string") recent.set(cwd, now());
      } catch {
        // Nothing remembered: the first request's checkout is warmed after it.
      }
      // The first check comes once a quiet time may have passed, not a whole interval later.
      const requestAtStart = lastRequest;
      timers.push(setTimeout(() => firstCheck(requestAtStart), quietMs));
      timers.push(setInterval(() => void warmLatest(), input.intervalMs ?? WARM_INTERVAL_MS));
      for (const timer of timers) timer.unref();
    },
    stop() {
      for (const timer of timers.splice(0)) clearTimeout(timer);
      if (recheck !== null) clearTimeout(recheck);
      recheck = null;
    },
  };
}

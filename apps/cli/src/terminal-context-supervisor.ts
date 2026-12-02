// The host's release follower supervises the context server (resident-context-socket.md): it runs
// one per host, restarts it when it exits, and replaces it when the installed terminal hook runtime
// changes, so a server never outlives an upgrade.
import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  TERMINAL_CONTEXT_OVERRUN_EXIT_CODE,
  TERMINAL_CONTEXT_SERVER_READY,
} from "./terminal-context-request.js";
import { BACKGROUND_MARK } from "./background-mark.js";

const HASH = /^sha256:[a-f0-9]{64}$/u;
const FIRST_RESTART_MILLISECONDS = 200;
const LAST_RESTART_MILLISECONDS = 60_000;
/** A server that ran this long before exiting restarts at the first delay again. */
const STABLE_MILLISECONDS = 60_000;
/**
 * A server that has not exited this long after SIGTERM is killed. On SIGTERM it stops accepting at
 * once and finishes the hook in flight, which ends within the hook budget unless the hook overran.
 * This stays below launchd's default 20-second exit timeout for the follower service.
 */
const TERMINATE_MILLISECONDS = 15_000;

export interface TerminalContextRuntime {
  entry: string;
  contentHash: string;
}

/** The runtime the store's pointer names, or null when there is none or it is malformed. */
export async function currentTerminalContextRuntime(
  store: string,
): Promise<TerminalContextRuntime | null> {
  try {
    const pointer = JSON.parse(await readFile(resolve(store, "current.json"), "utf8")) as {
      contentHash?: unknown;
      directory?: unknown;
    };
    if (
      typeof pointer.contentHash !== "string" ||
      !HASH.test(pointer.contentHash) ||
      typeof pointer.directory !== "string" ||
      !/^[a-f0-9]{16}(?:-repair-[a-f0-9]{16})?$/u.test(pointer.directory)
    )
      return null;
    return {
      entry: resolve(store, pointer.directory, "runtime-v2.mjs"),
      contentHash: pointer.contentHash,
    };
  } catch {
    return null;
  }
}

/**
 * Whether the runtime has the server mode. A runtime from before it treats `context-server` as hook
 * arguments and exits at once, as happens for a moment while an upgrade moves the pointer.
 */
async function servesContext(runtime: TerminalContextRuntime): Promise<boolean> {
  try {
    return (await readFile(runtime.entry, "utf8")).includes('"context-server"');
  } catch {
    return false;
  }
}

export interface TerminalContextSupervisor {
  /** Starts the server, or replaces it when the store names another runtime. */
  ensure(): Promise<void>;
  stop(): Promise<void>;
}

export function superviseTerminalContextServer(input: {
  store: string;
  /** Test seam: starts the server process for `runtime`. */
  start?: (runtime: TerminalContextRuntime, store: string) => ChildProcess;
  now?: () => number;
  /** Test seam: whether a runtime has the server mode. */
  supports?: (runtime: TerminalContextRuntime) => Promise<boolean>;
}): TerminalContextSupervisor {
  const supports = input.supports ?? servesContext;
  const supported = new Map<string, boolean>();
  const now = input.now ?? (() => Date.now());
  const start =
    input.start ??
    ((runtime: TerminalContextRuntime, store: string) =>
      spawn(process.execPath, [runtime.entry, "context-server"], {
        cwd: store,
        env: { ...process.env, ...BACKGROUND_MARK },
        // A crash's trace reaches the host's log; the server never writes a request there. The
        // channel lets the server exit when this host dies.
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      }));
  let child: { process: ChildProcess; runtime: TerminalContextRuntime; startedAt: number } | null =
    null;
  let delay = FIRST_RESTART_MILLISECONDS;
  let restart: NodeJS.Timeout | null = null;
  let stopped = false;

  const launch = (runtime: TerminalContextRuntime) => {
    const server = start(runtime, input.store);
    const current = { process: server, runtime, startedAt: now() };
    child = current;
    server.on("error", () => undefined);
    // `close` also follows a spawn that failed, which emits no `exit`.
    let ready = false;
    server.on("message", (message: unknown) => {
      if ((message as { type?: unknown } | null)?.type === TERMINAL_CONTEXT_SERVER_READY)
        ready = true;
    });
    server.once("close", (code: number | null) => {
      if (child !== current) return;
      child = null;
      if (stopped) return;
      // A server that keeps failing backs off. One that served for a while restarts at the first
      // delay, and so does one that listened and then exited with the overrun code (ADR-0677): it
      // exited to drop a served hook's abandoned work, by design, and backing off after that left
      // hooks without a server for longer each time. A server that exits before it listened, or
      // with any other code, failed, so one that exits at once never restarts every 200 milliseconds.
      delay =
        (ready && code === TERMINAL_CONTEXT_OVERRUN_EXIT_CODE) ||
        now() - current.startedAt >= STABLE_MILLISECONDS
          ? FIRST_RESTART_MILLISECONDS
          : Math.min(delay * 2, LAST_RESTART_MILLISECONDS);
      restart = setTimeout(() => {
        restart = null;
        void supervisor.ensure();
      }, delay);
    });
  };

  const terminate = async () => {
    const current = child;
    child = null;
    if (current === null || current.process.exitCode !== null) return;
    await new Promise<void>((done) => {
      const kill = setTimeout(() => current.process.kill("SIGKILL"), TERMINATE_MILLISECONDS);
      current.process.once("close", () => {
        clearTimeout(kill);
        done();
      });
      current.process.kill("SIGTERM");
    });
  };

  const check = async () => {
    if (stopped || process.platform === "win32") return;
    const runtime = await currentTerminalContextRuntime(input.store);
    if (child !== null && runtime?.contentHash === child.runtime.contentHash) return;
    await terminate();
    if (runtime === null || stopped || restart !== null) return;
    if (!supported.has(runtime.contentHash))
      supported.set(runtime.contentHash, await supports(runtime));
    if (supported.get(runtime.contentHash) !== true || stopped) return;
    launch(runtime);
  };
  // Checks run one at a time: the follower's timer, its cycles, and a restart can overlap, and two
  // checks that both saw no server would start two.
  let checking: Promise<void> = Promise.resolve();

  const supervisor: TerminalContextSupervisor = {
    ensure() {
      const next = checking.then(check);
      checking = next.catch(() => undefined);
      return next;
    },
    async stop() {
      stopped = true;
      if (restart !== null) clearTimeout(restart);
      restart = null;
      await checking;
      await terminate();
    },
  };
  return supervisor;
}

// `lervo host check-slots` (ADR-0717): take a host check slot for a shell, hold it, show the
// slots, and set their cap. This entry parses arguments and composes the store with the process.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import {
  type CheckSlotStore,
  hostProcessAlive,
  openHostCheckSlots,
} from "@lervo/node-work-admission";

import { acquireCheckSlot } from "./check-slot-acquire.js";
import { checkSlotUnavailableText, formatCheckSlotStatus } from "./check-slot-format.js";
import { holdCheckSlot } from "./check-slot-hold.js";
import { hostProcessStartedAt } from "./check-slot-host.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";

export const checkSlotUsage = `  lervo host check-slots status [--json]
  lervo host check-slots cap <1-1024|auto> [--json]
  lervo host check-slots acquire --shell-pid <pid> --max-wait-seconds <0-86400>`;

const TICKET = /^[0-9a-f-]{36}$/u;
const MAXIMUM_CAP = 1024;
const MAXIMUM_WAIT_SECONDS = 86_400;

function invalid(): never {
  throw new CommandUsageError("The check slot arguments are invalid.", {
    code: "check_slot_arguments_invalid",
  });
}

function value(args: readonly string[], name: string): string {
  const at = args.indexOf(name);
  const found = at < 0 ? undefined : args[at + 1];
  return found ?? invalid();
}

function integer(text: string, minimum: number, maximum: number): number {
  if (!/^\d+$/u.test(text)) invalid();
  const number = Number(text);
  return number >= minimum && number <= maximum ? number : invalid();
}

const openStore = () => openHostCheckSlots();

function sleeper(signal?: AbortSignal) {
  return (milliseconds: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, milliseconds);
      signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });
}

/**
 * Starts this program detached as the holder of `ticket`, or null when it could not start.
 * `prefix` is how this program names its check-slot commands: `host check-slots` for the CLI,
 * `check-slots` for the hook runtime.
 */
function startHolder(
  prefix: readonly string[],
  ticket: string,
  shell: { pid: number; started: string | null },
): number | null {
  const entry = process.argv[1];
  if (entry === undefined) return null;
  try {
    const child = spawn(
      process.execPath,
      [
        entry,
        ...prefix,
        "hold",
        "--ticket",
        ticket,
        "--shell-pid",
        String(shell.pid),
        ...(shell.started === null ? [] : ["--shell-started", shell.started]),
      ],
      { detached: true, stdio: "ignore" },
    );
    child.on("error", () => undefined);
    child.unref();
    return child.pid ?? null;
  } catch {
    return null;
  }
}

/**
 * Waits for a slot for the shell. When the slots cannot be used at all, the command runs, and the
 * line it prints says it has no slot; only a wait that gives up stops it.
 */
async function runAcquire(
  args: readonly string[],
  io: CliIo,
  prefix: readonly string[],
): Promise<number> {
  const shellPid = integer(value(args, "--shell-pid"), 1, 2 ** 31 - 1);
  const maxWaitSeconds = integer(value(args, "--max-wait-seconds"), 0, MAXIMUM_WAIT_SECONDS);
  const controller = new AbortController();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const stop = (signal: NodeJS.Signals) => controller.abort(signal);
  for (const signal of signals) process.on(signal, stop);
  let store: CheckSlotStore | null = null;
  const ticket = randomUUID();
  // Read while the shell surely runs, since it is waiting for this process.
  const shellStarted = hostProcessStartedAt(shellPid);
  try {
    store = openStore();
    const result = await acquireCheckSlot(
      { shellPid, maxWaitSeconds },
      {
        store,
        ticket,
        pid: process.pid,
        now: Date.now,
        sleep: sleeper(controller.signal),
        random: Math.random,
        startHolder: (ticket, pid) => startHolder(prefix, ticket, { pid, started: shellStarted }),
        report: io.stderr,
        interrupted: controller.signal,
      },
    );
    return result.status;
  } catch (error) {
    try {
      store?.release(ticket);
    } catch {
      // The ticket's owner is this process; once it exits, the next poll removes the ticket.
    }
    const code = (error as { code?: unknown }).code;
    io.stderr(checkSlotUnavailableText(typeof code === "string" ? code : "unexpected_error"));
    return 0;
  } finally {
    for (const signal of signals) process.off(signal, stop);
    store?.close();
  }
}

async function runHold(args: readonly string[]): Promise<number> {
  const ticket = value(args, "--ticket");
  if (!TICKET.test(ticket)) invalid();
  const shellPid = integer(value(args, "--shell-pid"), 1, 2 ** 31 - 1);
  const startedAt = args.indexOf("--shell-started");
  const shellStarted = startedAt < 0 ? null : (args[startedAt + 1] ?? invalid());
  const store = openStore();
  try {
    await holdCheckSlot(
      { ticket, shellPid, shellStarted },
      {
        store,
        pid: process.pid,
        now: Date.now,
        sleep: sleeper(),
        alive: hostProcessAlive,
        startedAt: hostProcessStartedAt,
      },
    );
    return 0;
  } finally {
    store.close();
  }
}

function runStatus(args: readonly string[], io: CliIo): number {
  const store = openStore();
  try {
    const snapshot = store.snapshot(Date.now());
    io.stdout(
      args.includes("--json") ? `${JSON.stringify(snapshot)}\n` : formatCheckSlotStatus(snapshot),
    );
    return 0;
  } finally {
    store.close();
  }
}

function runCap(args: readonly string[], io: CliIo): number {
  const requested = args[0] ?? invalid();
  const cap = requested === "auto" ? null : integer(requested, 1, MAXIMUM_CAP);
  const store = openStore();
  try {
    const result = store.setCap(cap);
    io.stdout(
      args.includes("--json")
        ? `${JSON.stringify(result)}\n`
        : `Host check slots: ${result.cap} (${result.source === "auto" ? `the default for ${result.parallelism} CPUs` : "set for this host"})\n`,
    );
    return 0;
  } finally {
    store.close();
  }
}

/**
 * Runs a check-slot subcommand: `lervo host check-slots <subcommand>`, or, from a replaced command,
 * the hook runtime's `check-slots <subcommand>`, whose `prefix` is `["check-slots"]`.
 */
export async function runCheckSlotCommand(
  args: string[],
  io: CliIo,
  prefix: readonly string[] = ["host", "check-slots"],
): Promise<number> {
  const json = args.includes("--json");
  try {
    switch (args[0]) {
      case "acquire":
        return await runAcquire(args.slice(1), io, prefix);
      case "hold":
        return await runHold(args.slice(1));
      case "status":
        return runStatus(args.slice(1), io);
      case "cap":
        return runCap(args.slice(1), io);
      default:
        return invalid();
    }
  } catch (error) {
    writeCommandError(io, error, { json, usage: checkSlotUsage });
    return 1;
  }
}

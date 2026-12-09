// Taking a host check slot for a shell (ADR-0717): wait in line, say why, and hand the slot to a
// detached holder that releases it when the shell exits. A wait that gives up runs nothing.
import {
  type CheckSlotPoll,
  type CheckSlotStore,
  CheckSlotStoreBusy,
  type CheckSlotWaitOutcome,
} from "@lervo/node-work-admission";

import type { CheckSlotLine } from "./check-slot-format.js";
import {
  checkSlotGaveUpText,
  checkSlotStillWaitingText,
  checkSlotStoppedText,
  checkSlotTakenText,
  checkSlotUnavailableText,
  checkSlotWaitingText,
} from "./check-slot-format.js";
import { CHECK_SLOT_GAVE_UP_STATUS } from "./heavy-check-rewrite.js";

/** How often a waiting process asks again, before its jitter. */
const POLL_MS = 1000;
const POLL_JITTER_MS = 250;
/** How often a waiting session hears that it still waits. */
const REPORT_EVERY_MS = 15_000;
/** A wait shorter than this is not reported when the slot is taken. */
const NOTICED_WAIT_MS = 1000;
/** The shell's status for a process ended by each signal the wait listens for. */
const SIGNAL_STATUS: Readonly<Record<string, number>> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export interface CheckSlotAcquirePorts {
  readonly store: CheckSlotStore;
  readonly ticket: string;
  readonly pid: number;
  now(): number;
  sleep(milliseconds: number): Promise<void>;
  random(): number;
  /** Starts the detached holder for `ticket`, returning its process ID, or null when it failed. */
  startHolder(ticket: string, shellPid: number): number | null;
  /** Writes to standard error, which the agent reads in the tool output. */
  report(text: string): void;
  /** Aborts, with the signal's name as its reason, when the wait is stopped. */
  readonly interrupted: AbortSignal;
}

export interface CheckSlotAcquireResult {
  readonly outcome: CheckSlotWaitOutcome | "holder_failed";
  readonly status: number;
}

/** One poll, or null when the database stayed busy: nothing was decided, so the wait goes on. */
function poll(ports: CheckSlotAcquirePorts, now: number): CheckSlotPoll | null {
  try {
    return ports.store.poll(ports.ticket, ports.pid, now);
  } catch (error) {
    if (error instanceof CheckSlotStoreBusy) return null;
    throw error;
  }
}

/** How many times the hand-over to the holder is tried while the database stays busy. */
const HANDOFF_TRIES = 3;

/**
 * Makes `holder` the ticket's owner. False when the ticket is gone, or the database stayed busy
 * for every try: this process's exit would then free a slot the command still runs under.
 */
async function handedOff(ports: CheckSlotAcquirePorts, holder: number): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return ports.store.refresh(ports.ticket, holder, ports.now());
    } catch (error) {
      if (!(error instanceof CheckSlotStoreBusy) || attempt >= HANDOFF_TRIES) return false;
      await ports.sleep(POLL_MS);
    }
  }
}

/**
 * Waits up to `maxWaitSeconds` for a host check slot for `shellPid`. Admitted, it starts the
 * holder, makes the holder the ticket's owner, and returns 0 so the shell runs the command. Past
 * the wait, or stopped by a signal, it removes its ticket, says so, and returns a non-zero status,
 * so the shell's `&&` runs nothing. A database that stays busy is waited out like a full host. A
 * holder that did not start leaves no ticket, and the command runs with a line saying it has no
 * slot.
 */
export async function acquireCheckSlot(
  input: { shellPid: number; maxWaitSeconds: number },
  ports: CheckSlotAcquirePorts,
): Promise<CheckSlotAcquireResult> {
  const { store, ticket } = ports;
  const startedAt = ports.now();
  let last: CheckSlotLine | null = null;
  let reportedAt = startedAt;
  // Bookkeeping only: a ticket left behind belongs to this process and goes when it exits, and a
  // wait not counted changes no outcome.
  const finish = (outcome: CheckSlotWaitOutcome) => {
    try {
      if (outcome !== "admitted") store.release(ticket);
      store.recordWait(ports.now(), ports.now() - startedAt, outcome);
    } catch {
      // See above.
    }
  };
  for (;;) {
    if (ports.interrupted.aborted) {
      const reason: unknown = ports.interrupted.reason;
      const signal = typeof reason === "string" ? reason : "SIGINT";
      finish("abandoned");
      ports.report(checkSlotStoppedText(signal, ports.now() - startedAt));
      return { outcome: "abandoned", status: SIGNAL_STATUS[signal] ?? 130 };
    }
    const now = ports.now();
    const polled = poll(ports, now);
    if (polled?.standing.admitted === true) {
      const holder = ports.startHolder(ticket, input.shellPid);
      if (holder === null || !(await handedOff(ports, holder))) {
        // Without a holder the slot would be gone when this process exits: say so, and run.
        finish("abandoned");
        ports.report(checkSlotUnavailableText("its holder did not start"));
        return { outcome: "holder_failed", status: 0 };
      }
      finish("admitted");
      if (now - startedAt >= NOTICED_WAIT_MS) ports.report(checkSlotTakenText(now - startedAt));
      return { outcome: "admitted", status: 0 };
    }
    if (polled !== null && !polled.standing.admitted) {
      const line = {
        holding: polled.standing.holding,
        place: polled.standing.place,
        cap: polled.cap,
      };
      if (last === null) ports.report(checkSlotWaitingText(line, input.maxWaitSeconds));
      else if (now - reportedAt >= REPORT_EVERY_MS) {
        ports.report(checkSlotStillWaitingText(line, now - startedAt));
        reportedAt = now;
      }
      last = line;
    }
    if (now - startedAt >= input.maxWaitSeconds * 1000) {
      finish("gave_up");
      ports.report(checkSlotGaveUpText(last, now - startedAt));
      return { outcome: "gave_up", status: CHECK_SLOT_GAVE_UP_STATUS };
    }
    await ports.sleep(POLL_MS + Math.floor(ports.random() * POLL_JITTER_MS));
  }
}

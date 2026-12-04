// Taking a host check slot for a shell (ADR-0717): wait in line, say why, and hand the slot to a
// detached holder that releases it when the shell exits. A wait that gives up runs nothing.
import type { CheckSlotLine } from "./check-slot-format.js";
import {
  checkSlotGaveUpText,
  checkSlotStillWaitingText,
  checkSlotTakenText,
  checkSlotUnavailableText,
  checkSlotWaitingText,
} from "./check-slot-format.js";
import type { CheckSlotStore, CheckSlotWaitOutcome } from "./check-slot-store.js";
import { CHECK_SLOT_GAVE_UP_STATUS } from "./heavy-check-rewrite.js";

/** How often a waiting process asks again, before its jitter. */
const POLL_MS = 1000;
const POLL_JITTER_MS = 250;
/** How often a waiting session hears that it still waits. */
const REPORT_EVERY_MS = 15_000;
/** A wait shorter than this is not reported when the slot is taken. */
const NOTICED_WAIT_MS = 1000;
/** The exit status of a wait stopped by a signal. */
export const CHECK_SLOT_INTERRUPTED_STATUS = 130;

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
  /** Aborts when the wait is interrupted or the call timed out. */
  readonly interrupted: AbortSignal;
}

export interface CheckSlotAcquireResult {
  readonly outcome: CheckSlotWaitOutcome | "holder_failed";
  readonly status: number;
}

/**
 * Waits up to `maxWaitSeconds` for a host check slot for `shellPid`. Admitted, it starts the
 * holder, makes the holder the ticket's owner, and returns 0 so the shell runs the command. Past
 * the wait, or interrupted, it removes its ticket and returns a non-zero status, so the shell's
 * `&&` runs nothing. A holder that did not start leaves no ticket, and the command runs with a
 * line saying it has no slot.
 */
export async function acquireCheckSlot(
  input: { shellPid: number; maxWaitSeconds: number },
  ports: CheckSlotAcquirePorts,
): Promise<CheckSlotAcquireResult> {
  const { store, ticket } = ports;
  const startedAt = ports.now();
  let last: CheckSlotLine | null = null;
  let reportedAt = startedAt;
  const finish = (outcome: CheckSlotWaitOutcome) => {
    if (outcome !== "admitted") store.release(ticket);
    store.recordWait(ports.now(), ports.now() - startedAt, outcome);
  };
  for (;;) {
    if (ports.interrupted.aborted) {
      finish("abandoned");
      return { outcome: "abandoned", status: CHECK_SLOT_INTERRUPTED_STATUS };
    }
    const now = ports.now();
    const { standing, cap } = store.poll(ticket, ports.pid, now);
    if (standing.admitted) {
      const holder = ports.startHolder(ticket, input.shellPid);
      if (holder === null || !store.refresh(ticket, holder, ports.now())) {
        // Without a holder the slot would be gone when this process exits: say so, and run.
        finish("abandoned");
        ports.report(checkSlotUnavailableText("its holder did not start"));
        return { outcome: "holder_failed", status: 0 };
      }
      finish("admitted");
      if (now - startedAt >= NOTICED_WAIT_MS) ports.report(checkSlotTakenText(now - startedAt));
      return { outcome: "admitted", status: 0 };
    }
    const line = { holding: standing.holding, place: standing.place, cap };
    if (last === null) ports.report(checkSlotWaitingText(line, input.maxWaitSeconds));
    else if (now - reportedAt >= REPORT_EVERY_MS) {
      ports.report(checkSlotStillWaitingText(line, now - startedAt));
      reportedAt = now;
    }
    last = line;
    if (now - startedAt >= input.maxWaitSeconds * 1000) {
      finish("gave_up");
      ports.report(checkSlotGaveUpText(line, now - startedAt));
      return { outcome: "gave_up", status: CHECK_SLOT_GAVE_UP_STATUS };
    }
    await ports.sleep(POLL_MS + Math.floor(ports.random() * POLL_JITTER_MS));
  }
}

// A host check slot for work a long-lived process runs itself (ADR-0717, ADR-0793), such as the
// resident's background verification suites. The process waits in line under its own ID, keeps
// its ticket fresh while the work runs, and gives the slot back when the work ends.
import { randomUUID } from "node:crypto";

import { openHostCheckSlots } from "./check-slot-host.js";
import {
  type CheckSlotPoll,
  type CheckSlotStore,
  CheckSlotStoreBusy,
  CheckSlotStoreUnavailable,
  type CheckSlotWaitOutcome,
} from "./check-slot-store.js";

/** How often a waiting process asks again, before its jitter, as the acquire step does. */
const POLL_MS = 1000;
const POLL_JITTER_MS = 250;
/** How often a holding process refreshes its ticket, as the shell's holder does. */
const REFRESH_MS = 20_000;

export interface InProcessCheckSlotPorts {
  /** Opens the host's slots; a throw means they cannot be used here. */
  open(): CheckSlotStore;
  readonly pid: number;
  ticket(): string;
  now(): number;
  /** Resolves after `milliseconds`, or as soon as `signal` aborts. */
  sleep(milliseconds: number, signal?: AbortSignal): Promise<void>;
  random(): number;
  /** Starts refreshing the ticket every {@link REFRESH_MS}, and returns how to stop. */
  every(milliseconds: number, tick: () => void): () => void;
  /** Says the work runs without a slot, and why. */
  report(text: string): void;
}

function abortableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The ports for this process on this host: its default slot directory and its own process ID. */
export function hostInProcessCheckSlotPorts(): InProcessCheckSlotPorts {
  return {
    open: () => openHostCheckSlots(),
    pid: process.pid,
    ticket: () => randomUUID(),
    now: () => Date.now(),
    sleep: abortableSleep,
    random: Math.random,
    every: (milliseconds, tick) => {
      const timer = setInterval(tick, milliseconds);
      timer.unref();
      return () => clearInterval(timer);
    },
    report: (text) => process.stderr.write(`${text}\n`),
  };
}

/** One poll, or null when the database stayed busy: nothing was decided, so the wait goes on. */
function poll(store: CheckSlotStore, ticket: string, ports: InProcessCheckSlotPorts) {
  try {
    return store.poll(ticket, ports.pid, ports.now());
  } catch (error) {
    if (error instanceof CheckSlotStoreBusy) return null;
    throw error;
  }
}

/** Bookkeeping only: a ticket left behind goes once this process stops refreshing it. */
function quietly(work: () => void): void {
  try {
    work();
  } catch {
    // See above.
  }
}

const unusable = (error: unknown) =>
  error instanceof CheckSlotStoreUnavailable ? error.code : "the slot store failed";

/**
 * Runs `work` while this process holds one of the host's check slots. It waits in line, without a
 * limit, until it is admitted or `signal` aborts; an abort removes its ticket and rejects with the
 * signal's reason, so nothing runs as if it had been checked. Slots that cannot be used run `work`
 * without one, with a reported reason, as a heavy command in a session does: the cap is a throttle,
 * not a safety check.
 */
export async function underHostCheckSlot<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
  ports: InProcessCheckSlotPorts = hostInProcessCheckSlotPorts(),
): Promise<T> {
  let store: CheckSlotStore;
  try {
    store = ports.open();
  } catch (error) {
    ports.report(
      `Lervo could not open the host check slots (${unusable(error)}), so this verification suite runs without a slot.`,
    );
    return work();
  }
  const ticket = ports.ticket();
  const startedAt = ports.now();
  const finish = (outcome: CheckSlotWaitOutcome) =>
    quietly(() => {
      if (outcome !== "admitted") store.release(ticket);
      store.recordWait(ports.now(), ports.now() - startedAt, outcome);
    });
  try {
    for (;;) {
      if (signal?.aborted === true) {
        finish("abandoned");
        throw signal.reason;
      }
      let polled: CheckSlotPoll | null;
      try {
        polled = poll(store, ticket, ports);
      } catch (error) {
        quietly(() => store.release(ticket));
        ports.report(
          `Lervo could not use the host check slots (${unusable(error)}), so this verification suite runs without a slot.`,
        );
        return await work();
      }
      if (polled?.standing.admitted === true) break;
      await ports.sleep(POLL_MS + Math.floor(ports.random() * POLL_JITTER_MS), signal);
    }
    finish("admitted");
    const stop = ports.every(REFRESH_MS, () =>
      quietly(() => void store.refresh(ticket, ports.pid, ports.now())),
    );
    try {
      return await work();
    } finally {
      stop();
      quietly(() => store.release(ticket));
    }
  } finally {
    store.close();
  }
}

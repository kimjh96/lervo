// The detached holder of a host check slot (ADR-0717): it keeps the ticket fresh while the shell
// runs and releases it within about a second of the shell's exit, however the shell ended.
import type { CheckSlotStore } from "./check-slot-store.js";

/** How often the holder checks that the shell still runs. */
const SHELL_CHECK_MS = 1000;
/** How often the holder refreshes its ticket, well inside the two silent minutes that end it. */
const REFRESH_MS = 20_000;

export interface CheckSlotHoldPorts {
  readonly store: CheckSlotStore;
  readonly pid: number;
  now(): number;
  sleep(milliseconds: number): Promise<void>;
  alive(pid: number): boolean;
}

/**
 * Whether the ticket is still there after refreshing it. A database busy past its wait is not a
 * lost ticket: the holder keeps holding and refreshes again on its next turn.
 */
function refreshed(store: CheckSlotStore, ticket: string, pid: number, now: number): boolean {
  try {
    return store.refresh(ticket, pid, now);
  } catch {
    return true;
  }
}

/**
 * Holds `ticket` while `shellPid` runs, then releases it. It stops at once, leaving the ticket
 * alone, when the ticket is gone, since then it holds nothing.
 */
export async function holdCheckSlot(
  input: { ticket: string; shellPid: number },
  ports: CheckSlotHoldPorts,
): Promise<void> {
  const { store } = ports;
  let refreshedAt = ports.now();
  if (!store.refresh(input.ticket, ports.pid, refreshedAt)) return;
  while (ports.alive(input.shellPid)) {
    await ports.sleep(SHELL_CHECK_MS);
    const now = ports.now();
    if (now - refreshedAt < REFRESH_MS) continue;
    if (!refreshed(store, input.ticket, ports.pid, now)) return;
    refreshedAt = now;
  }
  store.release(input.ticket);
}

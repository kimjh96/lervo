// The detached holder of a host check slot (ADR-0717): it keeps the ticket fresh while the shell
// runs and releases it within about a second of the shell's exit, however the shell ended, and
// at the latest after an hour.
import type { CheckSlotStore } from "@lervo/node-work-admission";

/** How often the holder checks that the shell still runs. */
const SHELL_CHECK_MS = 1000;
/** How often the holder refreshes its ticket and checks the shell is the same process. */
const REFRESH_MS = 20_000;
/**
 * The longest a slot is held. A heavy check that runs longer keeps running without its slot; a
 * shell that never ends, or a holder that cannot see its end, gives the slot back.
 */
export const CHECK_SLOT_MAXIMUM_HOLD_MS = 60 * 60 * 1000;

export interface CheckSlotHoldPorts {
  readonly store: CheckSlotStore;
  readonly pid: number;
  now(): number;
  sleep(milliseconds: number): Promise<void>;
  alive(pid: number): boolean;
  /** When a process started, or null when that cannot be read. */
  startedAt(pid: number): string | null;
}

/**
 * Whether the ticket is still there after refreshing it. A database that stays busy, or fails
 * any other way, is not a lost ticket: the holder keeps holding and tries again on its next turn,
 * since a holder that stopped here would give up a slot its command still runs under.
 */
function refreshed(store: CheckSlotStore, ticket: string, pid: number, now: number): boolean {
  try {
    return store.refresh(ticket, pid, now);
  } catch {
    return true;
  }
}

/**
 * Holds `ticket` while the shell runs, then releases it. The shell is `shellPid` as long as that
 * process runs and, every refresh, still started at `shellStarted`, so a process that reused the
 * ID after the shell ended does not keep the slot. It stops at once, leaving the ticket alone,
 * when the ticket is gone, since then it holds nothing.
 */
export async function holdCheckSlot(
  input: { ticket: string; shellPid: number; shellStarted: string | null },
  ports: CheckSlotHoldPorts,
): Promise<void> {
  const { store } = ports;
  const heldAt = ports.now();
  let refreshedAt = heldAt;
  if (!refreshed(store, input.ticket, ports.pid, refreshedAt)) return;
  const sameShell = () => {
    if (input.shellStarted === null) return true;
    const started = ports.startedAt(input.shellPid);
    return started === null || started === input.shellStarted;
  };
  while (ports.alive(input.shellPid)) {
    await ports.sleep(SHELL_CHECK_MS);
    const now = ports.now();
    if (now - heldAt >= CHECK_SLOT_MAXIMUM_HOLD_MS) break;
    if (now - refreshedAt < REFRESH_MS) continue;
    if (!sameShell()) break;
    if (!refreshed(store, input.ticket, ports.pid, now)) return;
    refreshedAt = now;
  }
  try {
    store.release(input.ticket);
  } catch {
    // The ticket's owner is this process; once it exits, the next poll removes the ticket.
  }
}

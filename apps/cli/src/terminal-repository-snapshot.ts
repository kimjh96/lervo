import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import {
  capturePersistentRepositorySnapshot,
  defaultRepositorySnapshotPolicy,
  type CapturedRepositorySnapshot,
  type RepositorySnapshotCacheTemperature,
} from "@lervo/orchestrator";

import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";

const hookSnapshotDeadline = new AsyncLocalStorage<number>();

export function withTerminalSnapshotDeadline<T>(
  deadlineMs: number,
  operation: () => Promise<T>,
): Promise<T> {
  return hookSnapshotDeadline.run(deadlineMs, operation);
}

/**
 * How long before the hook's own deadline the capture stops, so a capture that runs out of time
 * persists the hashes it computed before the hook gives up on it and the process ends. Writing
 * lervo's 2.35 MB cache took 3–7 ms on a loaded Mac (2026-11-25); the cache is read before the
 * capture starts, so only the write falls in this reserve, which leaves room for a slower host.
 */
export const TERMINAL_SNAPSHOT_PERSIST_MARGIN_MS = 500;

/**
 * Terminal hooks reuse private stat-identity hashes so a prompt or Stop never rehashes everything.
 * `onCacheTemperature` hears whether this capture found hashes to reuse.
 */
export function captureTerminalRepositorySnapshot(
  root: string,
  deadlineMs?: number,
  onCacheTemperature?: (temperature: RepositorySnapshotCacheTemperature) => void,
): Promise<CapturedRepositorySnapshot> {
  deadlineMs ??= hookSnapshotDeadline.getStore();
  return capturePersistentRepositorySnapshot(
    root,
    terminalRepositorySnapshotCachePath(root),
    {
      ...defaultRepositorySnapshotPolicy,
      ...(deadlineMs === undefined
        ? {}
        : { deadlineMs: deadlineMs - TERMINAL_SNAPSHOT_PERSIST_MARGIN_MS }),
    },
    undefined,
    onCacheTemperature === undefined ? undefined : { onCacheTemperature },
  );
}

/**
 * The hook's `repository_snapshot` stage: the capture, timed under the stage's deadline, with the
 * stage's cold state taken from whether the capture found hashes to reuse.
 */
export function measureTerminalRepositorySnapshot(
  root: string,
  timing: TerminalStageObservationPort,
): Promise<CapturedRepositorySnapshot> {
  return timing.measure("repository_snapshot", () =>
    captureTerminalRepositorySnapshot(root, timing.deadlineMs, (temperature) =>
      timing.coldState?.("repository_snapshot", temperature),
    ),
  );
}

/**
 * Captures outside the hook's snapshot deadline, to confirm what finished work saw before caching
 * it. A hook that already ran out of time would otherwise fail the confirmation at once, so slow
 * work that overran once, such as a cold checkout's knowledge scan, would never be cached and every
 * later turn would overrun the same way.
 */
export function captureTerminalRepositorySnapshotWithoutDeadline(
  root: string,
): Promise<CapturedRepositorySnapshot> {
  return hookSnapshotDeadline.exit(() => captureTerminalRepositorySnapshot(root));
}

/** Where a checkout keeps the stat-identity hashes its terminal hooks reuse. */
export function terminalRepositorySnapshotCachePath(root: string): string {
  return resolve(root, ".lervo/state/cache/terminal-repository-snapshot.json");
}

// What someone changes in the capture state file while a capture cycle runs: dismissing a held
// item, or reopening one a review closed. The cycle holds the file's contents for minutes, so its
// write would otherwise put back what was dismissed and close again what was reopened. Each edit,
// and the cycle's final write, rewrite the file under one short lock, and the cycle's write keeps
// every edit made since it read the file.
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { INSTRUCTION_CAPTURE_ROOT } from "./instruction-capture-queue.js";
import {
  readInstructionCaptureState,
  writeInstructionCaptureState,
  type HeldCapture,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";

const STATE_LOCK_PATH = `${INSTRUCTION_CAPTURE_ROOT}/state.lock`;

function withStateLock<T>(root: string, update: () => Promise<T>): Promise<T> {
  return withSqliteFileLock(resolve(root, STATE_LOCK_PATH), update);
}

const ids = (items: readonly HeldCapture[] | undefined) =>
  new Set((items ?? []).map((item) => item.captureId));

/**
 * The cycle's state with the edits made since it read `base`, as `latest` holds them: an item
 * dismissed since, gone from both lists there, leaves the cycle's lists too; an item reopened
 * since replaces the cycle's copy, held and out of its closed list.
 */
export function keepStateEdits(
  base: InstructionCaptureState,
  latest: InstructionCaptureState,
  mine: InstructionCaptureState,
): InstructionCaptureState {
  const kept = new Set([...ids(latest.held), ...ids(latest.closed)]);
  const dismissed = new Set([...ids(base.held)].filter((id) => !kept.has(id)));
  const reopenedBefore = new Map(base.held.map((item) => [item.captureId, item.reopenedAt]));
  const reopened = latest.held.filter(
    (item) =>
      item.reopenedAt !== undefined && reopenedBefore.get(item.captureId) !== item.reopenedAt,
  );
  const changed = new Set([...dismissed, ...reopened.map((item) => item.captureId)]);
  if (changed.size === 0) return mine;
  return {
    ...mine,
    held: [...mine.held.filter((item) => !changed.has(item.captureId)), ...reopened],
    ...(mine.closed === undefined
      ? {}
      : { closed: mine.closed.filter((item) => !changed.has(item.captureId)) }),
  };
}

/** The state a cycle works on, and an untouched copy of what it read for `writeCycleState`. */
export async function readCycleState(
  root: string,
): Promise<{ state: InstructionCaptureState; base: InstructionCaptureState }> {
  const state = await readInstructionCaptureState(root);
  return { state, base: structuredClone(state) };
}

/**
 * Writes a cycle's state, keeping what was dismissed or reopened since it read `base`. The cycle
 * goes on with the state and base returned here: what is dismissed after this write is then told
 * from what the cycle held itself.
 */
export async function writeCycleState(
  root: string,
  base: InstructionCaptureState,
  mine: InstructionCaptureState,
  now: Date,
): Promise<{ state: InstructionCaptureState; base: InstructionCaptureState }> {
  return withStateLock(root, async () => {
    const latest = await readInstructionCaptureState(root);
    const state = keepStateEdits(base, latest, mine);
    await writeInstructionCaptureState(root, state, now);
    return { state, base: structuredClone(state) };
  });
}

/**
 * Brings back one item a review closed, held again from `now` for another 30 days. Its
 * `capturedAt` stays when it was first captured. `false` when none was closed.
 */
export function reopenClosedStateCapture(
  root: string,
  captureId: string,
  now: Date,
): Promise<boolean> {
  return withStateLock(root, async () => {
    const state = await readInstructionCaptureState(root);
    const entry = (state.closed ?? []).find((item) => item.captureId === captureId);
    if (entry === undefined) return false;
    const { closed: _closed, reviewed: _reviewed, ...rest } = entry;
    await writeInstructionCaptureState(
      root,
      {
        ...state,
        closed: (state.closed ?? []).filter((item) => item.captureId !== captureId),
        held: [...state.held, { ...rest, reopenedAt: now.toISOString() }],
      },
      now,
    );
    return true;
  });
}

/** Removes one held item; returns false when it was not held. */
export function dismissHeldCapture(root: string, captureId: string, now: Date): Promise<boolean> {
  return withStateLock(root, async () => {
    const state = await readInstructionCaptureState(root);
    const held = state.held.filter((entry) => entry.captureId !== captureId);
    if (held.length === state.held.length) return false;
    await writeInstructionCaptureState(root, { ...state, held }, now);
    return true;
  });
}

import { resolve } from "node:path";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/** Where a repository keeps the order of its next maintenance turn. */
export const MAINTENANCE_SCHEDULE_PATH = ".lervo/state/knowledge/maintenance-schedule.json";
const SCHEDULE_VERSION = 1;
const MAXIMUM_BYTES = 1024;
/** The convergence turns between two reserved preparations. */
const TURNS_BEFORE_PREPARATION = 2;

interface MaintenanceSchedule {
  convergenceTurns: number;
  /** ADR-1053: a turn began and convergence has not begun since. */
  convergenceOverdue: boolean;
}

/** A schedule that is absent or does not read orders the next turn as the first one. */
async function readSchedule(path: string): Promise<MaintenanceSchedule> {
  const read = await readPrivateJsonFile(path, MAXIMUM_BYTES);
  const value =
    read.status === "read"
      ? (read.value as {
          schemaVersion?: unknown;
          convergenceTurns?: unknown;
          convergenceOverdue?: unknown;
        } | null)
      : null;
  if (value?.schemaVersion !== SCHEDULE_VERSION)
    return { convergenceTurns: 0, convergenceOverdue: false };
  const turns = value.convergenceTurns;
  return {
    convergenceTurns:
      typeof turns === "number" &&
      Number.isInteger(turns) &&
      turns >= 0 &&
      turns <= TURNS_BEFORE_PREPARATION
        ? turns
        : 0,
    convergenceOverdue: value.convergenceOverdue === true,
  };
}

const writeSchedule = (path: string, schedule: MaintenanceSchedule) =>
  writePrivateJsonFile(path, { schemaVersion: SCHEDULE_VERSION, ...schedule });

/** A bounded reservation counter; it schedules read-only preparation and grants no authority. */
export async function reserveFreshnessPreparation(root: string): Promise<boolean> {
  const path = resolve(root, MAINTENANCE_SCHEDULE_PATH);
  const schedule = await readSchedule(path);
  const prepares = schedule.convergenceTurns >= TURNS_BEFORE_PREPARATION;
  await writeSchedule(path, {
    ...schedule,
    convergenceTurns: prepares ? 0 : schedule.convergenceTurns + 1,
  });
  return prepares;
}

/**
 * ADR-1053: begins a turn, and answers whether the last one ended before convergence began, so this
 * one begins with it. Convergence is overdue from here until `convergenceNoLongerOverdue`, so a turn
 * that gives way, fails, or dies before convergence needs no write of its own.
 */
export async function turnBeginsWithConvergence(root: string): Promise<boolean> {
  const path = resolve(root, MAINTENANCE_SCHEDULE_PATH);
  const schedule = await readSchedule(path);
  if (!schedule.convergenceOverdue)
    await writeSchedule(path, { ...schedule, convergenceOverdue: true });
  return schedule.convergenceOverdue;
}

/** Convergence began, or the turn was never one of convergence; the next turn keeps its order. */
export async function convergenceNoLongerOverdue(root: string): Promise<void> {
  const path = resolve(root, MAINTENANCE_SCHEDULE_PATH);
  const schedule = await readSchedule(path);
  if (schedule.convergenceOverdue)
    await writeSchedule(path, { ...schedule, convergenceOverdue: false });
}

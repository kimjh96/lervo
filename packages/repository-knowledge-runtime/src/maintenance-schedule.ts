import { resolve } from "node:path";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/** Where a repository keeps which steps of its maintenance turns wait, and since when. */
export const MAINTENANCE_SCHEDULE_PATH = ".lervo/state/knowledge/maintenance-schedule.json";
const SCHEDULE_VERSION = 2;
/** The version before steps were kept; it held only the mark that convergence was overdue. */
const SCHEDULE_VERSION_WITHOUT_STEPS = 1;
const MAXIMUM_BYTES = 16 * 1024;

/** One step of a maintenance turn, as the schedule sees it. */
export interface ScheduledStep {
  name: string;
  /** A step that is due only every so many turns; absent, it is due in every turn. */
  everyTurns?: number;
}

/** What the schedule keeps of one step. It holds names, times, and a count, and no content. */
export interface StepRecord {
  /** The start of the turn since which the step waits; null once its wait ended. */
  waitingSince: string | null;
  /** When the step last ran to its own end; null when this record never saw that. */
  lastRanAt: string | null;
  /** The turns begun since the step last ended its work; it counts only for `everyTurns`. */
  turnsSince: number;
}

const NEVER: StepRecord = { waitingSince: null, lastRanAt: null, turnsSince: 0 };

const instantOrNull = (value: unknown): string | null =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;

function stepRecord(value: unknown): StepRecord {
  if (typeof value !== "object" || value === null) return NEVER;
  const { waitingSince, lastRanAt, turnsSince } = value as Record<keyof StepRecord, unknown>;
  return {
    waitingSince: instantOrNull(waitingSince),
    lastRanAt: instantOrNull(lastRanAt),
    turnsSince: Number.isSafeInteger(turnsSince) && Number(turnsSince) > 0 ? Number(turnsSince) : 0,
  };
}

export type MaintenanceScheduleReading =
  /** `absent`: no turn wrote it yet; `unreadable`: what it says is unknown. */
  { status: "absent" | "unreadable" } | { status: "read"; steps: ReadonlyMap<string, StepRecord> };

export async function readMaintenanceSchedule(root: string): Promise<MaintenanceScheduleReading> {
  const read = await readPrivateJsonFile(resolve(root, MAINTENANCE_SCHEDULE_PATH), MAXIMUM_BYTES);
  if (read.status === "absent") return { status: "absent" };
  if (read.status === "invalid") return { status: "unreadable" };
  const value = read.value as { schemaVersion?: unknown; steps?: unknown } | null;
  // It says as much of the steps as no schedule does.
  if (value?.schemaVersion === SCHEDULE_VERSION_WITHOUT_STEPS) return { status: "absent" };
  if (value?.schemaVersion !== SCHEDULE_VERSION) return { status: "unreadable" };
  if (typeof value.steps !== "object" || value.steps === null) return { status: "unreadable" };
  return {
    status: "read",
    steps: new Map(Object.entries(value.steps).map(([name, step]) => [name, stepRecord(step)])),
  };
}

/** One turn's order, and what it tells the schedule while it runs. */
export interface MaintenanceTurn {
  /** The names of the steps due in this turn, in the order they begin. */
  order: readonly string[];
  /** The step no longer waits, though it did not end its work: it had its turn, or it failed. */
  waitEnds(name: string): Promise<void>;
  /** The step ended its work, and its wait; `ran` is false when it could not do any. */
  ended(name: string, ran: boolean): Promise<void>;
}

/**
 * Begins a turn: the steps that already waited come first, the longest wait before the others, and
 * the rest follow in their usual order. Every step due now waits from here until its wait is ended,
 * so a turn that gives way or dies needs no write of its own, and the next one begins with what
 * this one did not reach or did not let finish. A schedule that is absent or does not read gives the usual order.
 */
export async function beginMaintenanceTurn(
  root: string,
  usualOrder: readonly ScheduledStep[],
  now: () => Date,
): Promise<MaintenanceTurn> {
  const reading = await readMaintenanceSchedule(root);
  const known = reading.status === "read" ? reading.steps : new Map<string, StepRecord>();
  const startedAt = now().toISOString();
  const waited: { name: string; since: string }[] = [];
  const others: string[] = [];
  const steps = new Map<string, StepRecord>();
  for (const { name, everyTurns = 1 } of usualOrder) {
    const before = known.get(name) ?? NEVER;
    const turnsSince = Math.min(before.turnsSince + 1, everyTurns);
    // A step that waits stays due: only its end starts the count again.
    const due = turnsSince >= everyTurns;
    steps.set(name, {
      ...before,
      turnsSince,
      waitingSince: due ? (before.waitingSince ?? startedAt) : null,
    });
    if (before.waitingSince !== null) waited.push({ name, since: before.waitingSince });
    else if (due) others.push(name);
  }
  // The sort is stable, so steps that wait since the same turn keep their usual order.
  waited.sort((left, right) => Date.parse(left.since) - Date.parse(right.since));
  const path = resolve(root, MAINTENANCE_SCHEDULE_PATH);
  const write = () =>
    writePrivateJsonFile(path, {
      schemaVersion: SCHEDULE_VERSION,
      steps: Object.fromEntries(steps),
    });
  const change = (name: string, changed: Partial<StepRecord>) => {
    steps.set(name, { ...(steps.get(name) ?? NEVER), ...changed });
    return write();
  };
  await write();
  return {
    order: [...waited.map(({ name }) => name), ...others],
    waitEnds: (name) => change(name, { waitingSince: null }),
    ended: (name, ran) =>
      change(name, {
        waitingSince: null,
        turnsSince: 0,
        ...(ran ? { lastRanAt: now().toISOString() } : {}),
      }),
  };
}

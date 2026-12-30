import { CYCLE_STEPS, DOCUMENT_CHECK_STEPS } from "./cycle-step-order.js";
import { readMaintenanceSchedule, type StepRecord } from "./maintenance-schedule.js";

/** When a step last ran to its own end, and since when it waits for a turn that reaches it. */
type StepStanding = Pick<StepRecord, "lastRanAt" | "waitingSince">;

/** `not_recorded`: no turn kept its steps here yet; `unreadable`: what the schedule says is unknown. */
type NoStanding = { status: "not_recorded" | "unreadable" };

export type MaintenanceStepsStatus =
  NoStanding | { status: "read"; steps: ({ step: string } & StepStanding)[] };

export type DocumentCheckStatus = NoStanding | ({ status: "read" } & StepStanding);

/** Every step of this repository's maintenance turns, in their usual order. */
export async function maintenanceStepsStatus(root: string): Promise<MaintenanceStepsStatus> {
  const reading = await readMaintenanceSchedule(root);
  if (reading.status !== "read")
    return { status: reading.status === "absent" ? "not_recorded" : "unreadable" };
  return {
    status: "read",
    steps: CYCLE_STEPS.map(({ name }) => {
      const record = reading.steps.get(name);
      return {
        step: name,
        lastRanAt: record?.lastRanAt ?? null,
        waitingSince: record?.waitingSince ?? null,
      };
    }),
  };
}

const instants = (values: readonly (string | null)[]): string[] =>
  values
    .filter((value) => value !== null)
    .sort((left, right) => Date.parse(left) - Date.parse(right));

/** The same for the check of the documents: its latest run, and the longest wait of its steps. */
export async function documentCheckStatus(root: string): Promise<DocumentCheckStatus> {
  const status = await maintenanceStepsStatus(root);
  if (status.status !== "read") return status;
  const checks = status.steps.filter(({ step }) =>
    DOCUMENT_CHECK_STEPS.some((name) => name === step),
  );
  return {
    status: "read",
    lastRanAt: instants(checks.map(({ lastRanAt }) => lastRanAt)).at(-1) ?? null,
    waitingSince: instants(checks.map(({ waitingSince }) => waitingSince))[0] ?? null,
  };
}

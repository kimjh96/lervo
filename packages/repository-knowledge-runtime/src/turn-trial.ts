// What every trial over agents' turns shares (ADR-0928, ADR-0974): one trial at a time with a start
// and an end, half of its turns in each arm, told by the turn's name alone, and what names a turn
// for the readers who grade it. `turn-trial-store.ts` keeps it.
import { createHash } from "node:crypto";

/** A trial ends by itself after at most this many days. */
export const MAXIMUM_TURN_TRIAL_DAYS = 14;

export interface TurnTrial {
  id: string;
  startedAt: string;
  endsAt: string;
}

/** What names one turn of a trial, whatever the trial records in it. */
export interface TurnTrialTurn {
  /** The turn's context event, which names it in Lervo's other records. */
  key: string;
  trialId: string;
  openedAt: string;
  provider: "claude" | "codex";
  /** The digest that names the provider session, whose turns are resampled together. */
  session: string;
  agentId: string;
  transcriptPath: string;
}

/** Whether `trial` covers `now`. */
export function turnTrialRuns(trial: TurnTrial, now: Date): boolean {
  return Date.parse(trial.startedAt) <= now.getTime() && now.getTime() < Date.parse(trial.endsAt);
}

/**
 * Whether a turn is in the trial's first half. The trial's own ID is hashed with the turn, so the
 * halves of two trials that run together cross: each arm of one holds both arms of the other.
 */
export function inFirstTrialHalf(trialId: string, turnKey: string): boolean {
  const first = createHash("sha256").update(`${trialId}\0${turnKey}`).digest()[0]!;
  return first % 2 === 0;
}

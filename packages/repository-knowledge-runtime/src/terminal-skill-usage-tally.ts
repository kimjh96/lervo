import type { EventEnvelope } from "@lervo/schemas";

import { transcriptNamesSkills } from "./terminal-skill-transcript-capability.js";

export const TERMINAL_SKILL_USAGE_EVENT_TYPES = [
  "terminal.skill.observed",
  "terminal.skill.turn_assessed",
] as const;

const HOUR_MILLISECONDS = 3_600_000;
const WINDOW_MILLISECONDS = 30 * 24 * HOUR_MILLISECONDS;
/** The event IDs one count keeps as its evidence. */
const MAXIMUM_EVIDENCE = 20;

/** Counts by the hour they were observed in, as milliseconds since the epoch. */
type HourCounts = Record<string, number>;

interface Evidence {
  eventId: string;
  hour: number;
}

interface Count {
  hours: HourCounts;
  /** The newest events that were counted, oldest first. */
  evidence: Evidence[];
}

/** The four counts of assessed turns. A turn of a provider whose
 * transcript names no skill is `unknown` whatever else it is. */
const OUTCOMES = ["observed", "unavailable", "truncated", "unknown"] as const;
type Outcome = (typeof OUTCOMES)[number];

/**
 * What the usage projection reads of the skill events, by the hour. Its size follows the hours of
 * the window and the skills that were invoked, never the number of turns.
 */
export interface TerminalSkillUsageTally {
  turns: Record<Outcome, Count>;
  skills: (Count & { skillId: string; path: string })[];
}

type SkillUsageEvent = Pick<EventEnvelope, "type" | "eventId" | "payload">;

export function emptyTerminalSkillUsageTally(): TerminalSkillUsageTally {
  const count = (): Count => ({ hours: {}, evidence: [] });
  return {
    turns: { observed: count(), unavailable: count(), truncated: count(), unknown: count() },
    skills: [],
  };
}

const hourOf = (milliseconds: number) =>
  Math.floor(milliseconds / HOUR_MILLISECONDS) * HOUR_MILLISECONDS;

/** Where the trailing 30 days begin: at the start of an hour, so a whole hour is in or out. */
export function terminalSkillUsageWindowStart(now: Date): number {
  return hourOf(now.getTime() - WINDOW_MILLISECONDS);
}

function add(count: Count, eventId: string, hour: number): void {
  count.hours[hour] = (count.hours[hour] ?? 0) + 1;
  count.evidence.push({ eventId, hour });
  if (count.evidence.length > MAXIMUM_EVIDENCE) count.evidence.shift();
}

function outcomesOf(event: SkillUsageEvent): Outcome[] {
  const { skillTelemetry, provider } = event.payload;
  const namesSkills = transcriptNamesSkills(provider);
  return OUTCOMES.filter((outcome) => {
    if (outcome === "observed") return skillTelemetry === outcome && namesSkills === true;
    if (outcome === "unknown") return skillTelemetry === outcome || namesSkills === false;
    return skillTelemetry === outcome;
  });
}

/** Counts events, in their order. An event whose time cannot be read is in no window. */
export function tallyTerminalSkillUsage(
  tally: TerminalSkillUsageTally,
  events: readonly SkillUsageEvent[],
): void {
  for (const event of events) {
    const hour = hourOf(Date.parse(String(event.payload.observedAt)));
    if (Number.isNaN(hour)) continue;
    if (event.type === "terminal.skill.turn_assessed") {
      for (const outcome of outcomesOf(event)) add(tally.turns[outcome], event.eventId, hour);
      continue;
    }
    if (event.type !== "terminal.skill.observed") continue;
    const { skillId, path } = event.payload;
    if (typeof skillId !== "string" || typeof path !== "string") continue;
    let skill = tally.skills.find((entry) => entry.skillId === skillId && entry.path === path);
    if (skill === undefined) {
      skill = { skillId, path, hours: {}, evidence: [] };
      tally.skills.push(skill);
    }
    add(skill, event.eventId, hour);
  }
}

/** Drops the hours before the window. It only moves forward, so none of them returns. */
export function forgetBeforeTerminalSkillWindow(tally: TerminalSkillUsageTally, now: Date): void {
  const start = terminalSkillUsageWindowStart(now);
  for (const count of [...Object.values(tally.turns), ...tally.skills]) {
    for (const hour of Object.keys(count.hours)) if (Number(hour) < start) delete count.hours[hour];
    count.evidence = count.evidence.filter(({ hour }) => hour >= start);
  }
  tally.skills = tally.skills.filter(({ hours }) => Object.keys(hours).length > 0);
}

/** One count within the window, over tallies whose events come in this order. */
export function countInTerminalSkillWindow(
  counts: readonly (Count | undefined)[],
  now: Date,
): { count: number; evidenceEventIds: string[] } {
  const start = terminalSkillUsageWindowStart(now);
  const isInside = (hour: number) => hour >= start && hour <= now.getTime();
  const present = counts.filter((count) => count !== undefined);
  return {
    count: present
      .flatMap(({ hours }) => Object.entries(hours))
      .reduce((sum, [hour, value]) => (isInside(Number(hour)) ? sum + value : sum), 0),
    evidenceEventIds: present
      .flatMap(({ evidence }) => evidence)
      .filter(({ hour }) => isInside(hour))
      .slice(-MAXIMUM_EVIDENCE)
      .map(({ eventId }) => eventId),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function isCount(value: unknown): value is Count {
  return (
    isRecord(value) &&
    isRecord(value.hours) &&
    Object.entries(value.hours).every(
      ([hour, count]) => Number.isSafeInteger(Number(hour)) && Number.isSafeInteger(count),
    ) &&
    Array.isArray(value.evidence) &&
    value.evidence.length <= MAXIMUM_EVIDENCE &&
    value.evidence.every(
      (entry) =>
        isRecord(entry) && typeof entry.eventId === "string" && Number.isSafeInteger(entry.hour),
    )
  );
}

/** Whether a stored value is a tally this module wrote. */
export function isTerminalSkillUsageTally(value: unknown): value is TerminalSkillUsageTally {
  if (!isRecord(value) || !isRecord(value.turns) || !Array.isArray(value.skills)) return false;
  const { turns } = value;
  return (
    OUTCOMES.every((outcome) => isCount(turns[outcome])) &&
    value.skills.every(
      (skill) =>
        isRecord(skill) &&
        typeof skill.skillId === "string" &&
        typeof skill.path === "string" &&
        isCount(skill),
    )
  );
}

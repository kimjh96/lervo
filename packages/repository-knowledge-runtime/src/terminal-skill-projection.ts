import type { EventEnvelope } from "@lervo/schemas";
import type { InstalledTerminalSkill } from "./terminal-installed-skills.js";
import {
  countInTerminalSkillWindow,
  emptyTerminalSkillUsageTally,
  tallyTerminalSkillUsage,
  terminalSkillUsageWindowStart,
  type TerminalSkillUsageTally,
} from "./terminal-skill-usage-tally.js";

/** Fully observed turns without an invocation that make a skill a retirement candidate. */
const RETIREMENT_OBSERVED_TURNS = 20;

export interface TerminalSkillUsageProjection {
  schemaVersion: 1;
  projectedAt: string;
  windowStart: string;
  observedTurnCount: number;
  unavailableTurnCount: number;
  truncatedTurnCount: number;
  unknownTurnCount: number;
  assessmentEventIds: string[];
  skills: Array<
    InstalledTerminalSkill & {
      observedInvocationCount: number;
      retirementCandidate: boolean;
      reviewOwner: "principal_proxy";
      evidenceEventIds: string[];
    }
  >;
}

/**
 * A usage proxy, never proof that a skill body was followed or authority to remove it.
 */
export function projectTerminalSkillTallies(input: {
  skills: readonly InstalledTerminalSkill[];
  /** The events of the log. */
  recorded: TerminalSkillUsageTally;
  /** Turns kept on this host alone: their invocations count, their coverage does not. */
  privately?: TerminalSkillUsageTally;
  now: Date;
}): TerminalSkillUsageProjection {
  const { recorded, privately, now } = input;
  const turns = (outcome: keyof TerminalSkillUsageTally["turns"]) =>
    countInTerminalSkillWindow([recorded.turns[outcome]], now);
  const observed = turns("observed");
  return {
    schemaVersion: 1,
    projectedAt: now.toISOString(),
    windowStart: new Date(terminalSkillUsageWindowStart(now)).toISOString(),
    observedTurnCount: observed.count,
    unavailableTurnCount: turns("unavailable").count,
    truncatedTurnCount: turns("truncated").count,
    unknownTurnCount: turns("unknown").count,
    assessmentEventIds: observed.evidenceEventIds,
    skills: input.skills.map((skill) => {
      const invocations = countInTerminalSkillWindow(
        [privately, recorded].map((tally) =>
          tally?.skills.find(
            ({ skillId, path }) => skillId === skill.skillId && path === skill.path,
          ),
        ),
        now,
      );
      return {
        ...skill,
        observedInvocationCount: invocations.count,
        retirementCandidate: observed.count >= RETIREMENT_OBSERVED_TURNS && invocations.count === 0,
        reviewOwner: "principal_proxy",
        evidenceEventIds: invocations.evidenceEventIds,
      };
    }),
  };
}

/** The same projection from the events themselves. */
export function projectTerminalSkillUsage(input: {
  skills: readonly InstalledTerminalSkill[];
  events: readonly Pick<EventEnvelope, "type" | "eventId" | "payload">[];
  now: Date;
}): TerminalSkillUsageProjection {
  const tally = emptyTerminalSkillUsageTally();
  const isPast = (event: { payload: EventEnvelope["payload"] }) =>
    Date.parse(String(event.payload.observedAt)) <= input.now.getTime();
  tallyTerminalSkillUsage(tally, input.events.filter(isPast));
  return projectTerminalSkillTallies({ skills: input.skills, recorded: tally, now: input.now });
}

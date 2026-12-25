// ADR-0945: the day report's send-backs per rule, by both paths, and what followed. Records that
// cannot be read are reported as unreadable with a code, never as a day that sent nothing back.
import { dayScanFailure } from "./owner-rule-day-scan-start.js";
import {
  ruleSendBackCounts,
  type HeldRuleCounts,
  type NextCallRuleCounts,
  type SendBackRead,
} from "./owner-rule-send-back-counts.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RuleSendBackSectionRow {
  ruleId: string;
  held: HeldRuleCounts;
  nextCall: NextCallRuleCounts;
}

export type RuleSendBackSection =
  | {
      status: "read";
      rules: RuleSendBackSectionRow[];
      /** Session records that could not be read, whose send-backs no rule holds. */
      unreadable: number;
      /** Whether a bound on the records may have dropped send-backs of the day. */
      mayBeCut: boolean;
    }
  | { status: "unreadable"; reason: string };

function added<T extends { [K in keyof T]: number }>(left: T, right: T): T {
  const sum = { ...left };
  for (const key of Object.keys(right) as (keyof T)[])
    sum[key] = (left[key] + right[key]) as T[keyof T];
  return sum;
}

/** The day's send-backs per rule, every agent's together, those of an unknown agent too. */
export async function ruleSendBackSection(input: {
  day: string;
  entries: readonly TurnJudgmentEntry[];
  read: (since: Date) => Promise<SendBackRead>;
}): Promise<RuleSendBackSection> {
  const from = new Date(`${input.day}T00:00:00.000Z`);
  try {
    const counts = ruleSendBackCounts(await input.read(from), input.entries, {
      from,
      to: new Date(from.getTime() + DAY_MS),
    });
    const rules = new Map<string, RuleSendBackSectionRow>();
    for (const { ruleId, held, nextCall } of counts.rows) {
      const rule = rules.get(ruleId);
      rules.set(ruleId, {
        ruleId,
        held: rule === undefined ? held : added(rule.held, held),
        nextCall: rule === undefined ? nextCall : added(rule.nextCall, nextCall),
      });
    }
    return {
      status: "read",
      rules: [...rules.values()].sort((left, right) => (left.ruleId < right.ruleId ? -1 : 1)),
      unreadable: counts.unreadable,
      mayBeCut: counts.mayBeCut,
    };
  } catch (error) {
    return { status: "unreadable", reason: dayScanFailure(error) };
  }
}

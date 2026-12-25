// ADR-0853: for `lervo knowledge rules violations`, how each confirmed break's rule had reached the
// session before the act, and what the period's deliveries carried. The act's time is the time of
// the transcript line it starts at; a break without a readable line has unknown reach, never full.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { turnSubjectSource } from "@lervo/repository-knowledge";
import {
  readOwnerRuleDayReport,
  readRuleDeliveries,
  ruleDeliveryCounts,
  ruleDeliveryScanStart,
  ruleReachBefore,
  UNKNOWN_RULE_REACH,
  type RuleDelivery,
  type RuleDeliveryCounts,
  type RuleReach,
  type TurnJudgmentEntry,
  type TurnJudgmentViolation,
} from "@lervo/repository-knowledge-runtime";

import { knowledgeReading } from "./terminal-knowledge-reading.js";

/**
 * How far before the period a session's records are read. A rule last delivered before this reads as
 * not received, or unknown when no later record names the context's start.
 */
const REACH_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** A longer transcript line is not read, so its time is unknown. */
const MAXIMUM_LINE_BYTES = 1024 * 1024;
const LINE_PART_BYTES = 64 * 1024;

/** How the breaks' rules had reached their sessions; `null` when the store could not be read. */
export interface RuleBreakReach {
  of: (violation: TurnJudgmentViolation) => RuleReach;
  deliveries: RuleDeliveryCounts | null;
}

/** The transcript line that starts at byte `at`, or null when it does not read whole. */
async function transcriptLineAt(path: string, at: number): Promise<string | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (file === null) return null;
  try {
    const parts: Buffer[] = [];
    for (let read = 0; read < MAXIMUM_LINE_BYTES;) {
      const { bytesRead, buffer } = await file.read(
        Buffer.alloc(LINE_PART_BYTES),
        0,
        LINE_PART_BYTES,
        at + read,
      );
      if (bytesRead === 0) return null;
      const end = buffer.subarray(0, bytesRead).indexOf(0x0a);
      parts.push(buffer.subarray(0, end === -1 ? bytesRead : end));
      if (end !== -1) return Buffer.concat(parts).toString("utf8");
      read += bytesRead;
    }
    return null;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

async function reachOf(
  entry: TurnJudgmentEntry,
  violation: TurnJudgmentViolation,
  transcript: { path: string } | null | undefined,
  deliveries: readonly RuleDelivery[],
): Promise<RuleReach> {
  // A delivery record names owner rules only, so how an instruction reached its agent is not known.
  if (turnSubjectSource(violation.ruleId).source === "agent_instruction") return UNKNOWN_RULE_REACH;
  const reading = knowledgeReading(entry.provider);
  if (!transcript || violation.at === undefined || reading?.lineTime === undefined)
    return UNKNOWN_RULE_REACH;
  const line = await transcriptLineAt(transcript.path, violation.at);
  const before = line === null ? null : reading.lineTime(line);
  if (before === null) return UNKNOWN_RULE_REACH;
  return ruleReachBefore({ deliveries, ruleId: violation.ruleId, before });
}

/** Reads the deliveries around the period and settles each break of its entries against them. */
export async function readRuleBreakReach(input: {
  root: string;
  entries: readonly TurnJudgmentEntry[];
  since: Date;
  agentId: string | null;
  now: Date;
}): Promise<RuleBreakReach> {
  const from = new Date(input.since.getTime() - REACH_LOOKBACK_MS);
  const deliveries = await ruleDeliveryScanStart(from, (day) =>
    readOwnerRuleDayReport(input.root, day),
  )
    .then((afterSeq) =>
      readRuleDeliveries(input.root, {
        from: from.toISOString(),
        to: input.now.toISOString(),
        afterSeq,
      }),
    )
    .then(
      (scan) => scan.deliveries,
      () => null,
    );
  if (deliveries === null) return { of: () => UNKNOWN_RULE_REACH, deliveries: null };
  const bySession = new Map<string, RuleDelivery[]>();
  for (const item of deliveries) {
    const ofSession = bySession.get(item.sessionDigest);
    if (ofSession === undefined) bySession.set(item.sessionDigest, [item]);
    else ofSession.push(item);
  }
  const reached = new Map<TurnJudgmentViolation, RuleReach>();
  for (const entry of input.entries) {
    if (Date.parse(entry.at) < input.since.getTime()) continue;
    const ofSession = bySession.get(entry.sessionDigest) ?? [];
    const breaks = [
      ...entry.violations.map((violation) => ({ violation, in: entry.transcript })),
      ...(entry.afterHold?.violations ?? []).map((violation) => ({
        violation,
        in: entry.afterHold!.transcript ?? entry.transcript,
      })),
    ];
    for (const item of breaks)
      reached.set(item.violation, await reachOf(entry, item.violation, item.in, ofSession));
  }
  return {
    of: (violation) => reached.get(violation) ?? UNKNOWN_RULE_REACH,
    deliveries: ruleDeliveryCounts(
      deliveries.filter(
        (item) =>
          item.at >= input.since.getTime() &&
          (input.agentId === null || item.agentId === input.agentId),
      ),
    ),
  };
}

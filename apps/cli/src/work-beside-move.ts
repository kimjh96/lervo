import type { WorkLedger, WorkRecord } from "@lervo/repository-knowledge";

import type { BeforeMove, Context } from "./work-command-moves.js";
import { problemReasonOf } from "./work-command-arguments.js";
import { learnedLine } from "./work-learned-command.js";
import { keepProblemReason } from "./work-problem-reason.js";
import { keepReturnReason } from "./work-return-reason.js";
import { recordRulePoints } from "./work-rule-point-results.js";
import { keepSentBackLesson, problemSentBack, returnSentBack } from "./work-sent-back-lesson.js";

interface WrittenMove {
  readonly ledger: WorkLedger;
  readonly record: WorkRecord;
  readonly move: Parameters<BeforeMove>[0];
  /** The reason a `return` gave, and the record as it stood before; null for any other move. */
  readonly returned: { readonly reason: string; readonly record: WorkRecord } | null;
}

/**
 * What a written move keeps beside it, each in its own store: what the agent learned (ADR-0726
 * decision 1, in its own words; the record and its verdicts already say what was done), why work
 * went back, for each record it reaches (pli_58e7f215) and as its author's lesson (ADR-0885,
 * ADR-0895), and the owner rule results the move gathered (ADR-0743). A move that wrote nothing
 * keeps nothing. Each note says what could not be kept; the move stands either way.
 */
export async function keepBesideMove(
  context: Context,
  roots: { readonly evidenceRoot: string; readonly executionRoot: string },
  written: WrittenMove,
  environment: NodeJS.ProcessEnv,
): Promise<string[]> {
  const { values, now, storage } = context;
  const { ledger, record, move, returned } = written;
  if (move.events.length === 0) return [];
  const learned =
    values.learned === undefined
      ? ""
      : await learnedLine(context, roots, record, values).catch(
          (error: unknown) =>
            `The work changed, but what you learned was not kept (${error instanceof Error ? error.message : String(error)}). Keep it with \`lervo agent memory record\`: ${values.learned!.trim()}`,
        );
  const by = context.caller.agent;
  const input = { move, by, at: now.toISOString() };
  const unkept =
    returned === null
      ? await keepProblemReason(values.problem, input, environment)
      : await keepReturnReason(returned.reason, input, environment);
  const sentBack =
    returned !== null
      ? returnSentBack(returned.record, { by, reason: returned.reason })
      : values.problem === undefined
        ? null
        : problemSentBack(ledger, record, {
            by,
            commit: values.commit ?? null,
            reason: problemReasonOf(values.problem),
          });
  const untaught =
    sentBack === null
      ? ""
      : await keepSentBackLesson(sentBack, {
          storage,
          executionRoot: roots.executionRoot,
          now,
        });
  const uncounted = await recordRulePoints(roots.evidenceRoot, context.rulePoints);
  return [learned, unkept, untaught, uncounted];
}

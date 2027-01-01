// What Git says of the commits `lervo work done` judges, and the merges each refusal names
// (pli_9d2c82ed, pli_1366198f, pli_9b0f6c60). The rules decide; this reads Git for them before the
// move and keeps a refusal's reason beside it, so a merge Git would not count is never silent.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  childrenOf,
  heldResult,
  partyName,
  sameParty,
  type WorkAgent,
  type WorkLanded,
  type WorkLedger,
  type WorkMove,
  type WorkRefusalCode,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { refusalText, standsText } from "./work-command-text.js";
import { holdingText } from "./work-holding-text.js";
import {
  approvedCommitsOf,
  landedBy,
  type LandedMiss,
  landedMissText,
  otherWorkIn,
  resultsAsked,
} from "./work-landed.js";

/** The merges Git would not count as carrying an approved commit, by the refusal they explain. */
export type RefusalMisses = Map<WorkRefusalCode, readonly LandedMiss[]>;

export interface DoneReading {
  readonly landed: WorkLanded;
  /** Whether these records still hold the results Git read. */
  current(latest: WorkLedger): boolean;
  /**
   * The misses each approval refusal names on this copy of the records: `work_not_approved` those
   * of the commit given, or of the held result `by` takes, as the rules decide it, and
   * `work_result_unapproved` those of the results under the record. `ownerDelegate` says whether
   * `by` acts for the owner (ADR-0765).
   */
  missesFor(latest: WorkLedger, by: WorkAgent, ownerDelegate?: boolean): RefusalMisses;
}

/**
 * Reads what the commit given, the record's held result, and the results under it land. A
 * requester that takes the result it holds names no commit, so its result's own is read too.
 */
export async function readDoneLanded(
  root: string,
  ledger: WorkLedger,
  itemId: string,
  commit: string | null,
): Promise<DoneReading> {
  const resultsOf = (records: WorkLedger) => [
    records.records.get(itemId)?.result?.commit ?? null,
    ...childrenOf(records, itemId).map((item) => item.result?.commit ?? null),
  ];
  const asked = resultsOf(ledger);
  const [, ...under] = asked;
  const judged = [itemId, ...childrenOf(ledger, itemId).map((item) => item.itemId)];
  const read = await landedBy(root, [
    { commit, approved: approvedCommitsOf(ledger, judged), otherWork: otherWorkIn(ledger) },
    ...resultsAsked(ledger, judged),
  ]);
  const missesOf = (commits: readonly (string | null)[]) =>
    [...new Set(commits)].flatMap((one) => read.misses.get(one ?? "") ?? []);
  return {
    landed: read.landed,
    // A result given since Git read the old one must start the move over (Bora on d0ecbe70b).
    current: (latest) => resultsOf(latest).join() === asked.join(),
    missesFor: (latest, by, ownerDelegate) => {
      const record = latest.records.get(itemId);
      const takes = record !== undefined && heldResult(latest, record, by, ownerDelegate);
      return new Map([
        // A result that names no commit is taken on the one given (ADR-0771).
        ["work_not_approved", missesOf([takes ? (record.result!.commit ?? commit) : commit])],
        ["work_result_unapproved", missesOf(under)],
      ]);
    },
  };
}

/**
 * A refused move, with a line for each reviewer's word that holds it (pli_b62c4560), and a line and
 * an entry in `merges` for each miss its code explains. Work that is not the caller's is named with
 * whoever has it now.
 */
export function refusalFailure(
  move: Extract<WorkMove, { ok: false }>,
  asked: {
    readonly storage: ProjectStorage;
    readonly caller: { readonly agent: WorkAgent };
    readonly misses: ReadonlyMap<WorkRefusalCode, readonly LandedMiss[]>;
  },
): CommandFailure {
  const shown = asked.misses.get(move.code) ?? [];
  const holding = move.holding ?? [];
  const refused =
    move.code === "work_not_yours" && move.itemId !== null
      ? readWorkLedger(asked.storage).records.get(move.itemId)
      : undefined;
  // Its holder is refused too, for what only its requester may do; it knows whose the work is.
  const stands =
    refused === undefined || sameParty(refused.with, asked.caller.agent)
      ? []
      : [standsText(refused)];
  const text = [
    [refusalText(move.code, move.involves), ...stands].join(" "),
    ...holdingText(holding, partyName).map((clause) => `${clause}.`),
    ...landedMissText(shown),
  ].join("\n");
  return new CommandFailure(move.code, text, {
    itemId: move.itemId,
    involves: move.involves,
    ...(holding.length === 0 ? {} : { holding }),
    ...(shown.length === 0 ? {} : { merges: shown }),
  });
}

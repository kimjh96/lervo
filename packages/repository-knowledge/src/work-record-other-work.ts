// pli_a4486fed: whether commits that landed beside an approved one are another work's, approved
// there. A result may name a later merge of the default branch, which held its approved commit
// already; what that merge brought is then no reason to call the reviewer again, unless the same work
// landed more in between. Work is told apart by its records alone, so what no record names is never
// taken for another work's.
import type { WorkLedger, WorkRecord } from "./work-record.js";
import { childrenOf, withAncestors } from "./work-record-links.js";
import { type Said, saidOf, standingApprovals } from "./work-record-verdicts.js";

/** The work a verdict judges: the record its review reviews, or the record it was said on. */
const judgedWork = ({ review }: Said): string => review.reviews ?? review.itemId;

/** These records and all the work under them; a circular chain ends. */
function withWorkUnder(ledger: WorkLedger, itemIds: readonly string[]): Set<string> {
  const found = new Set(itemIds);
  for (const itemId of found)
    for (const child of childrenOf(ledger, itemId)) found.add(child.itemId);
  return found;
}

/** Whether the record's result, or a push made for it, names one of the commits. */
function brought(
  ledger: WorkLedger,
  { itemId, reviews, result }: WorkRecord,
  commits: ReadonlySet<string>,
): boolean {
  if (reviews !== null) return false;
  const pushed = ledger.pushed.get(itemId);
  return [
    result?.commit,
    ...(pushed?.heads.map(({ commit }) => commit) ?? []),
    pushed?.landed?.commit,
    ...(pushed?.dropped ?? []),
    ...(pushed?.cleared ?? []),
  ].some((commit) => commit != null && commits.has(commit));
}

/**
 * Whether `commits`, one head and what it carries, are approved as the work of records apart from
 * the work `approved` was approved for: an approval of them stands there, no reviewer's problem
 * does, and neither a verdict, a result, nor a push names them for that work, for the work under
 * it, or for the work it is part of. `between` is what the default branch took since the approved
 * commit and that its approval does not cover: when that work, or work under it, names one of
 * those, more of the same work landed there, which `approved` says nothing of.
 */
export function approvedAsOtherWork(
  ledger: WorkLedger,
  approved: string,
  commits: readonly string[],
  between: readonly string[],
): boolean {
  const works = [...new Set(saidOf(ledger, [approved]).map(judgedWork))];
  if (works.length === 0) return false;
  const own = withWorkUnder(ledger, works);
  const named = new Set([...commits, ...between]);
  for (const itemId of own) {
    const record = ledger.records.get(itemId);
    if (record !== undefined && brought(ledger, record, named)) return false;
  }
  if (saidOf(ledger, between).some((said) => own.has(judgedWork(said)))) return false;
  for (const itemId of works) {
    const record = ledger.records.get(itemId);
    for (const above of record === undefined ? [] : withAncestors(ledger, record))
      own.add(above.itemId);
  }
  const said = saidOf(ledger, commits);
  const others = [...new Set(said.map(judgedWork))];
  if (others.some((itemId) => own.has(itemId))) return false;
  const reviewers = [...new Set(said.map(({ verdict }) => verdict.by.agentId))];
  const standing = reviewers.filter(
    (agentId) => standingApprovals(ledger, others, agentId, commits).length > 0,
  );
  const problem = said.some(
    ({ verdict }) => verdict.verdict === "problem" && !standing.includes(verdict.by.agentId),
  );
  return standing.length > 0 && !problem;
}

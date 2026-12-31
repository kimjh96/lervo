import type { DocumentFreshnessFindingV1 } from "./document-freshness-contract.js";
import { freshnessReasonEvidence, suspicionPaths } from "./document-freshness-queued-findings.js";
import type { QueuedDocumentFreshnessSuspicion } from "./document-freshness-suspicion-queue.js";

/**
 * ADR-1125: which of a document's open suspicions are asked now. One whose evidence cannot be
 * gathered must not hold back the others joined with it, so whoever gathers the evidence says which
 * questions it gave up, and a smaller question is asked in their place.
 */

/**
 * What the evidence stage says of a question: the paths that kept its evidence from being whole,
 * none of them when it cannot tell which, or null when it did not give the question up.
 */
export type GivenUpFreshnessQuestion = (
  finding: DocumentFreshnessFindingV1,
) => readonly string[] | null;

type Open = readonly QueuedDocumentFreshnessSuspicion[];

/**
 * ADR-1134: `open` as one suspicion for each evidence its reasons bring, in the same order. One
 * change can raise many reasons at once, and one of them that cannot be asked holds back no other.
 * Reasons over the same evidence stay together (ADR-1164): apart, each would be asked with all of
 * it, and one answer closes every line that names the same target. A reason that asks nothing is
 * in no part: an answer to any other closes it, and the documents it names take room.
 */
const byEvidence = (open: Open): Open =>
  open.flatMap((item) => {
    const parts = new Map<string, typeof item.document.reasons>();
    for (const reason of item.document.reasons) {
      const evidence = freshnessReasonEvidence(reason);
      if (evidence !== null) parts.set(evidence, [...(parts.get(evidence) ?? []), reason]);
    }
    return [...parts.values()].map((reasons) => ({
      ...item,
      document: { ...item.document, reasons },
    }));
  });

/**
 * ADR-1164: in how many parts a finding's question divides, by what its reasons bring. Those that
 * ask nothing count as one, because the question can be asked without them. A question of one part,
 * or without a suspicion, has no smaller one in its place.
 */
export function freshnessQuestionParts(
  finding: Pick<DocumentFreshnessFindingV1, "suspicions">,
): number {
  return Math.max(1, new Set((finding.suspicions ?? []).map(freshnessReasonEvidence)).size);
}

/** The reasons left once those that name one of `paths`, or a folder above it, are out. */
function withoutPaths(open: Open, paths: readonly string[]): Open {
  return open.filter(
    (item) =>
      !suspicionPaths(item).some((named) =>
        // A named folder stands for every path below it (ADR-1134).
        paths.some((path) => path === named || path.startsWith(`${named.replace(/\/$/u, "")}/`)),
      ),
  );
}

interface Asking {
  findingOf(open: Open): Promise<DocumentFreshnessFindingV1>;
  givenUp: GivenUpFreshnessQuestion;
}

/**
 * The finding over the largest part of `open` (newest first) that was not given up: without the
 * reasons that name the paths it was given up for, or, when that leaves none or no path is known,
 * over the newer half. Null when one part alone was given up. "in_every_part" when a path that no
 * reason names, such as a broken link's, keeps every part from being asked. `whole` is the finding
 * over all of `open`, when it was read already.
 */
async function firstAskable(
  open: Open,
  { findingOf, givenUp }: Asking,
  whole?: DocumentFreshnessFindingV1,
): Promise<DocumentFreshnessFindingV1 | "in_every_part" | null> {
  let tried = open;
  let finding = whole ?? (await findingOf(tried));
  for (;;) {
    const paths = givenUp(finding);
    if (paths === null) return finding;
    const others = withoutPaths(tried, paths);
    if (paths.length > 0 && others.length === tried.length) return "in_every_part";
    if (others.length > 0 && others.length < tried.length) tried = others;
    else if (tried.length > 1) tried = tried.slice(0, Math.ceil(tried.length / 2));
    else return null;
    finding = await findingOf(tried);
  }
}

/** The parts not given up alone, without older ones that name the paths one was given up for. */
async function askableAlone(open: Open, { findingOf, givenUp }: Asking): Promise<Open> {
  const askable: Array<Open[number]> = [];
  let left = open;
  while (left.length > 0) {
    const [part, ...others] = left as [Open[number], ...Open];
    const paths = givenUp(await findingOf([part]));
    if (paths === null) askable.push(part);
    left = paths === null ? others : withoutPaths(others, paths);
  }
  return askable;
}

/**
 * The finding over all of `open` (newest first), or over the part of it that can be asked. Once a
 * part was given up alone, every part given up alone is left out before the rest is divided
 * (ADR-1164), so no number of them keeps the others from being asked. What is left out stays open.
 * When nothing can be asked, it is the finding over all of `open`.
 */
export async function askableFinding(
  input: { open: Open } & Asking,
): Promise<DocumentFreshnessFindingV1> {
  const whole = await input.findingOf(input.open);
  if (input.givenUp(whole) === null) return whole;
  const parts = byEvidence(input.open);
  if (parts.length === 0) return whole;
  const reasons = (of: Open) => of.reduce((sum, item) => sum + item.document.reasons.length, 0);
  const complete = reasons(parts) === reasons(input.open);
  let found = await firstAskable(parts, input, complete ? whole : undefined);
  if (found === null) {
    const askable = await askableAlone(parts, input);
    if (askable.length > 0) found = await firstAskable(askable, input);
  }
  return found === null || found === "in_every_part" ? whole : found;
}

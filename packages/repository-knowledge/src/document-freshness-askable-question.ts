import type { DocumentFreshnessFindingV1 } from "./document-freshness-contract.js";
import { suspicionPaths } from "./document-freshness-queued-findings.js";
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

/** The most given-up questions of one document an observation goes past. */
const MAXIMUM_GIVEN_UP_QUESTIONS = 16;

type Open = readonly QueuedDocumentFreshnessSuspicion[];

/**
 * ADR-1134: `open` as one suspicion for each reason, in the same order. One change can raise many
 * reasons at once, and one of them that cannot be asked holds back no other.
 */
const byReason = (open: Open): Open =>
  open.flatMap((item) =>
    item.document.reasons.map((reason) => ({
      ...item,
      document: { ...item.document, reasons: [reason] },
    })),
  );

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

/**
 * The finding over all of `open` (newest first), or over the part of it that can be asked. Of a
 * question that was given up, the reasons that name the paths it was given up for are left out;
 * when that leaves none, or no path is known, the newer half is tried. A reason that cannot be
 * asked alone is left out, with those that name the same paths, and the rest starts over. What is
 * left out stays open. When nothing can be asked, it is the finding over all of `open`.
 */
export async function askableFinding(input: {
  open: Open;
  findingOf(open: Open): Promise<DocumentFreshnessFindingV1>;
  givenUp: GivenUpFreshnessQuestion;
}): Promise<DocumentFreshnessFindingV1> {
  const whole = await input.findingOf(input.open);
  let left = byReason(input.open);
  let tried = left;
  let finding = whole;
  for (let count = 0; count < MAXIMUM_GIVEN_UP_QUESTIONS; count += 1) {
    const paths = input.givenUp(finding);
    if (paths === null) return finding;
    const others = withoutPaths(tried, paths);
    // What no reason names, such as a broken link, stands in every smaller question too.
    if (paths.length > 0 && others.length === tried.length) return whole;
    if (others.length > 0 && others.length < tried.length) tried = others;
    else if (tried.length > 1) tried = tried.slice(0, Math.ceil(tried.length / 2));
    else {
      const [alone] = tried;
      left = withoutPaths(left, paths).filter((item) => item !== alone);
      tried = left;
    }
    if (tried.length === 0) return whole;
    finding = await input.findingOf(tried);
  }
  return whole;
}

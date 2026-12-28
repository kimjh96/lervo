import { documentFreshnessPathWithin } from "./document-freshness-path-state.js";
import { existingCommits, literalPathGit, residentGit } from "./document-freshness-resident-git.js";
import { suspicionReasonPaths } from "./document-freshness-resident-order.js";
import {
  documentFreshnessEntryQueued,
  type DocumentFreshnessSuspectDocument,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import { documentFreshnessSuspicionActionable } from "./document-freshness-suspicion.js";

/**
 * The turn-end sets of the agents' store that speak about `head`, each with the entries still
 * open past their grace. A turn works on its own branch, so a set counts once `head` reaches the
 * turn's commit, and an entry left open counts only when something it names differs from before the
 * turn: a change that was never committed did not land. The resident skips the commits of these
 * sets, so what their turns left open would reach nobody without this.
 */
export async function landedTurnEndSets(input: {
  root: string;
  head: string;
  now: Date;
  sets: readonly DocumentFreshnessSuspicionSetV1[];
}): Promise<DocumentFreshnessSuspicionSetV1[]> {
  const { root, head, now } = input;
  // Git is asked only about the turns that left something open, not about every kept set.
  const turnEnds = input.sets.flatMap((set) => {
    const { headRevision, baseRevision } = set;
    if (set.enforcementPoint !== "turn_end" || headRevision === null) return [];
    const open = set.documents.filter(
      (document) =>
        documentFreshnessEntryQueued(set, document, now) &&
        documentFreshnessSuspicionActionable(document),
    );
    return open.length === 0 ? [] : [{ set, headRevision, baseRevision, open }];
  });
  if (turnEnds.length === 0) return [];
  const known = await existingCommits(root, [
    ...new Set(turnEnds.flatMap((turn) => [turn.headRevision, turn.baseRevision ?? []].flat())),
  ]);
  const heads = [...new Set(turnEnds.map((turn) => turn.headRevision))].filter((revision) =>
    known.has(revision),
  );
  if (heads.length === 0) return [];
  const elsewhere = new Set(
    (await residentGit(root, ["rev-list", "--stdin"], `${heads.join("\n")}\n^${head}\n`)).split(
      "\n",
    ),
  );
  const landed: DocumentFreshnessSuspicionSetV1[] = [];
  for (const { set, headRevision, baseRevision, open } of turnEnds) {
    if (!known.has(headRevision) || elsewhere.has(headRevision)) continue;
    const kept =
      baseRevision === null || !known.has(baseRevision)
        ? new Set(open)
        : await landedEntries(root, baseRevision, head, open);
    landed.push({ ...set, documents: open.filter((document) => kept.has(document)) });
  }
  return landed;
}

/** The entries with a reason whose paths differ between `base` and `head`, or that names no path. */
async function landedEntries(
  root: string,
  base: string,
  head: string,
  entries: readonly DocumentFreshnessSuspectDocument[],
): Promise<Set<DocumentFreshnessSuspectDocument>> {
  const named = new Map(
    entries.map((entry) => [
      entry,
      entry.reasons.map((reason) => suspicionReasonPaths(entry.documentPath, reason)),
    ]),
  );
  const paths = [...new Set([...named.values()].flat(2).filter((path) => path !== null))];
  const changed =
    paths.length === 0
      ? []
      : (
          await literalPathGit(root, [
            ...["diff", "--name-only", "--no-renames", "-z", base, head, "--"],
            ...paths,
          ])
        )
          .split("\0")
          .filter(Boolean);
  return new Set(
    entries.filter((entry) =>
      named
        .get(entry)!
        .some(
          (reason) =>
            reason === null ||
            reason.some((path) => changed.some((file) => documentFreshnessPathWithin(file, path))),
        ),
    ),
  );
}

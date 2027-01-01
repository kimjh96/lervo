import type { DocumentStalenessGitPort, GitPathRevision } from "./document-staleness-git.js";
import { firstParentChanges } from "./first-parent-changes.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

const SCHEMA_VERSION = 1;

interface StoredRevisions {
  schemaVersion: typeof SCHEMA_VERSION;
  commit: string;
  latest: ReadonlyMap<string, GitPathRevision>;
}

/**
 * Reads each path's latest first-parent change from what an earlier lint kept, and asks Git only
 * for the commits since (ADR-1058). A commit that does not descend from the kept one along first
 * parents is read whole. The caller answers for a repository where a commit's name decides its
 * history.
 */
export function storedDocumentRevisions(input: {
  root: string;
  git: DocumentStalenessGitPort;
  stored: KeyedPreparationProjection | null;
}): { git: DocumentStalenessGitPort; snapshot: () => KeyedPreparationProjection | null } {
  const kept = new Map(input.stored?.entries as readonly [string, StoredRevisions][] | undefined);
  let learned = false;
  return {
    git: {
      ...input.git,
      async latestPathRevisions(pathspecs, range) {
        if (range?.since !== undefined) return input.git.latestPathRevisions(pathspecs, range);
        const commit = range?.tip ?? (await input.git.headRevision());
        const key = sha256(canonicalJson(pathspecs));
        const earlier = kept.get(key);
        const usable = earlier?.schemaVersion === SCHEMA_VERSION ? earlier : undefined;
        if (usable?.commit === commit) return new Map(usable.latest);
        const follows =
          usable !== undefined &&
          (await firstParentChanges(input.root, usable.commit, commit)) !== null;
        const latest = await input.git.latestPathRevisions(
          pathspecs,
          follows ? { tip: commit, since: usable.commit } : { tip: commit },
        );
        if (follows) {
          // Orders only rank changes, so every kept change ranks behind the newest ones read now.
          const offset = [...latest.values()].reduce(
            (most, { order }) => Math.max(most, order),
            -1,
          );
          for (const [path, revision] of usable.latest)
            if (!latest.has(path))
              latest.set(path, { ...revision, order: revision.order + offset + 1 });
        }
        kept.set(key, { schemaVersion: SCHEMA_VERSION, commit, latest: new Map(latest) });
        learned = true;
        return latest;
      },
    },
    // One entry per pathspec set, each replaced whole; the header carries what decides its value.
    snapshot: () =>
      learned
        ? {
            header: [...kept].map(([key, { commit }]) => [key, commit]),
            entries: [...kept],
          }
        : null,
  };
}

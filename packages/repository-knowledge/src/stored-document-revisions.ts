import type { DocumentStalenessGitPort, GitPathRevision } from "./document-staleness-git.js";
import type { ChangesSince } from "./first-parent-changes.js";
import { canonicalJson, sha256 } from "./integrity.js";
import type { KeyedPreparationProjection } from "./types.js";

const SCHEMA_VERSION = 2;

type Latest = ReadonlyMap<string, GitPathRevision>;

interface StoredRevisions {
  schemaVersion: typeof SCHEMA_VERSION;
  commit: string;
  latest: Latest;
  /** The commit's first parent, or null for one without. */
  parent: string | null;
  /** What `parent` says of each path the commit itself changed; null for one it did not know. */
  beneath: ReadonlyMap<string, GitPathRevision | null>;
}

/** The latest changes at one commit, to read on from. */
interface KnownRevisions {
  commit: string;
  latest: Latest;
}

/** `newer` over `older`. Orders only rank changes, so every older one ranks behind the newer. */
function ranked(newer: Latest, older: Latest): Map<string, GitPathRevision> {
  const offset = [...newer.values()].reduce((most, { order }) => Math.max(most, order), -1) + 1;
  const latest = new Map(newer);
  for (const [path, revision] of older)
    if (!latest.has(path)) latest.set(path, { ...revision, order: revision.order + offset });
  return latest;
}

/** What was kept at the commit `stored` stands on, before its own changes. */
function beneathStored(stored: StoredRevisions, parent: string): KnownRevisions {
  const latest = new Map(stored.latest);
  for (const [path, revision] of stored.beneath)
    if (revision === null) latest.delete(path);
    else latest.set(path, revision);
  return { commit: parent, latest };
}

/**
 * Reads each path's latest first-parent change from what an earlier lint kept, and asks Git only
 * for the commits since (ADR-1058). What is kept of a commit says also what stood before it: the
 * commit Lervo assembles for a knowledge store view is replaced by another on a later base, and
 * then only the base's new commits are read (ADR-1206). A commit that shares neither is read
 * whole. The caller answers for a repository where a commit's name decides its history.
 */
export function storedDocumentRevisions(input: {
  changesSince: ChangesSince;
  git: DocumentStalenessGitPort;
  /** The first parent of a commit, or null for one without. */
  parentOf: (commit: string) => Promise<string | null>;
  stored: KeyedPreparationProjection | null;
}): { git: DocumentStalenessGitPort; snapshot: () => KeyedPreparationProjection | null } {
  const kept = new Map(input.stored?.entries as readonly [string, StoredRevisions][] | undefined);
  let learned = false;
  const knownFor = async (key: string, commit: string): Promise<KnownRevisions | null> => {
    const earlier = kept.get(key);
    if (earlier?.schemaVersion !== SCHEMA_VERSION) return null;
    const shared = (await input.changesSince(earlier.commit, commit))?.shared;
    if (shared === earlier.commit) return earlier;
    return shared !== undefined && shared === earlier.parent
      ? beneathStored(earlier, shared)
      : null;
  };
  return {
    git: {
      ...input.git,
      async latestPathRevisions(pathspecs, range) {
        if (range?.since !== undefined) return input.git.latestPathRevisions(pathspecs, range);
        const commit = range?.tip ?? (await input.git.headRevision());
        const key = sha256(canonicalJson(pathspecs));
        const known = await knownFor(key, commit);
        if (known?.commit === commit) return new Map(known.latest);
        const readOn = async (tip: string, from: KnownRevisions | null): Promise<Latest> => {
          if (from === null) return input.git.latestPathRevisions(pathspecs, { tip });
          if (from.commit === tip) return from.latest;
          const since = { tip, since: from.commit };
          return ranked(await input.git.latestPathRevisions(pathspecs, since), from.latest);
        };
        const parent = await input.parentOf(commit);
        // Read up to the parent first, so what stood before this commit is known beside it.
        const before = parent === null ? null : await readOn(parent, known);
        const own =
          parent === null
            ? await readOn(commit, null)
            : await input.git.latestPathRevisions(pathspecs, { tip: commit, since: parent });
        const latest = before === null ? new Map(own) : ranked(own, before);
        const beneath = new Map([...own.keys()].map((path) => [path, before?.get(path) ?? null]));
        kept.set(key, { schemaVersion: SCHEMA_VERSION, commit, latest, parent, beneath });
        learned = true;
        return new Map(latest);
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

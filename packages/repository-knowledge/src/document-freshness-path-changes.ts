import type {
  DocumentFreshnessNamedObject,
  DocumentFreshnessPathChange,
} from "./document-freshness-contract.js";
import {
  suspicionChangedPaths,
  suspicionNamedPaths,
} from "./document-freshness-queued-findings.js";
import { residentGit } from "./document-freshness-resident-git.js";
import type { QueuedDocumentFreshnessSuspicion } from "./document-freshness-suspicion-queue.js";
import type { RaisedRevisions } from "./document-freshness-joined-suspicion.js";
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import { sha256 } from "./integrity.js";
import type { AskGit } from "./kept-git-answers.js";

/**
 * Git's argument for which removed file counts as renamed: one whose new file keeps at least half
 * of it. The finding and its evidence use this one value, so they name the same new path.
 */
export const RENAME_DETECTION = "-M50%";

const MAXIMUM_MISSING_TARGET_LOOKUPS = 32;

/** Git takes a path with one of these for a pattern, which files of other names can match. */
const PATTERN_CHARACTERS = /[*?[\]\\:]/u;

interface PathRename {
  deletedIn: string | null;
  renamedTo: string | null;
}

/** Where the changes of a question are read, and how Git is asked for them. */
interface ChangeReader {
  root: string;
  head: string;
  ask: AskGit;
}

async function renameTarget({ root, head, ask }: ChangeReader, path: string): Promise<PathRename> {
  const read = () => readRenameTarget(root, head, path);
  try {
    return await (PATTERN_CHARACTERS.test(path)
      ? read()
      : ask({ asks: ["rename_target", path], paths: [path] }, read));
  } catch {
    return { deletedIn: null, renamedTo: null };
  }
}

async function readRenameTarget(root: string, head: string, path: string): Promise<PathRename> {
  const deletedIn = (
    await residentGit(root, [
      "log",
      "-1",
      "--first-parent",
      "--format=%H",
      "--diff-filter=D",
      head,
      "--",
      path,
    ])
  ).trim();
  if (!/^[a-f0-9]{40,64}$/u.test(deletedIn)) return { deletedIn: null, renamedTo: null };
  const records = (
    await residentGit(root, [
      "diff",
      "--name-status",
      "-z",
      RENAME_DETECTION,
      `${deletedIn}^`,
      deletedIn,
    ])
  ).split("\0");
  for (let index = 0; index < records.length; index += 1) {
    const status = records[index]!;
    if (status.startsWith("R")) {
      const from = records[index + 1];
      const to = records[index + 2];
      index += 2;
      if (from === path && to !== undefined) return { deletedIn, renamedTo: to };
    } else if (status !== "") index += 1;
  }
  return { deletedIn, renamedTo: null };
}

/**
 * The object each of `paths` was at each of `revisions`, by `<revision>:<path>`. A commit always
 * holds the same, so that is asked once while every one of them is there; `head` moves on, and its
 * answer stands until a commit touches a path.
 */
async function objectsAt(
  { root, head, ask, revisions }: ChangeReader & { revisions: Pick<RaisedRevisions, "commits"> },
  at: readonly (string | null)[],
  paths: readonly string[],
): Promise<Map<string, string | null>> {
  const lookups = paths.flatMap((path) => at.map((revision) => `${revision ?? head}:${path}`));
  const read = () => gitDocumentStalenessPort(root).objectNames(lookups);
  if (at.some((revision) => revision !== null && !revisions.commits.has(revision))) return read();
  const names = await ask(
    { asks: ["objects", at, paths], paths: at.includes(null) ? paths : [] },
    async () => {
      const objects = await read();
      return lookups.map((lookup) => objects.get(lookup) ?? null);
    },
  );
  return new Map(lookups.map((lookup, index) => [lookup, names[index] ?? null]));
}

/** What the changes of a question are read with. */
type PathChangeInput = ChangeReader & {
  revisions: Pick<RaisedRevisions, "commits">;
  queued: QueuedDocumentFreshnessSuspicion | undefined;
};

/**
 * What happened to the paths a finding names: the queued change's, with their bytes before and after
 * it, and the missing targets, each with where Git says it moved.
 */
export async function connectedPathChanges(
  input: PathChangeInput & { missingTargets: readonly string[] },
): Promise<DocumentFreshnessPathChange[]> {
  const changes = new Map<string, DocumentFreshnessPathChange>();
  const verified = input.queued?.baseRevision ?? null;
  const after = input.queued?.headRevision ?? input.head;
  const changed = suspicionChangedPaths(input.queued);
  if (verified !== null && changed.length > 0) {
    const objects = await objectsAt(input, [verified, input.queued?.headRevision ?? null], changed);
    for (const path of changed) {
      const before = objects.get(`${verified}:${path}`) ?? null;
      const afterObject = objects.get(`${after}:${path}`) ?? null;
      const removed = before !== null && afterObject === null;
      const rename = removed ? await renameTarget(input, path) : null;
      changes.set(path, {
        path,
        beforeHash: before === null ? null : sha256(before),
        afterHash: afterObject === null ? null : sha256(afterObject),
        disposition:
          before === null
            ? "added"
            : removed
              ? rename?.renamedTo
                ? "renamed"
                : "deleted"
              : "modified",
        renamedTo: rename?.renamedTo ?? null,
      });
    }
  }
  for (const path of input.missingTargets.slice(0, MAXIMUM_MISSING_TARGET_LOOKUPS)) {
    if (changes.has(path)) continue;
    const rename = await renameTarget(input, path);
    changes.set(path, {
      path,
      beforeHash: null,
      afterHash: null,
      disposition: rename.renamedTo === null ? "deleted" : "renamed",
      renamedTo: rename.renamedTo,
    });
  }
  return [...changes.values()];
}

/** ADR-1117: what the queued change left at the paths its reasons name without a path change. */
export async function suspicionNamedObjects(
  input: PathChangeInput,
): Promise<DocumentFreshnessNamedObject[]> {
  const paths = suspicionNamedPaths(input.queued);
  if (paths.length === 0) return [];
  const revision = input.queued?.headRevision ?? input.head;
  const objects = await objectsAt(input, [input.queued?.headRevision ?? null], paths);
  return paths.map((path) => {
    const object = objects.get(`${revision}:${path}`) ?? null;
    return { path, objectHash: object === null ? null : sha256(object) };
  });
}

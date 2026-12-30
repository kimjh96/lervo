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
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import { sha256 } from "./integrity.js";

/**
 * Git's argument for which removed file counts as renamed: one whose new file keeps at least half
 * of it. The finding and its evidence use this one value, so they name the same new path.
 */
export const RENAME_DETECTION = "-M50%";

const MAXIMUM_MISSING_TARGET_LOOKUPS = 32;

async function renameTarget(
  root: string,
  path: string,
): Promise<{ deletedIn: string | null; renamedTo: string | null }> {
  try {
    const deletedIn = (
      await residentGit(root, [
        "log",
        "-1",
        "--first-parent",
        "--format=%H",
        "--diff-filter=D",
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
  } catch {
    return { deletedIn: null, renamedTo: null };
  }
}

/**
 * What happened to the paths a finding names: the queued change's, with their bytes before and after
 * it, and the missing targets, each with where Git says it moved.
 */
export async function connectedPathChanges(input: {
  root: string;
  head: string;
  queued: QueuedDocumentFreshnessSuspicion | undefined;
  missingTargets: readonly string[];
}): Promise<DocumentFreshnessPathChange[]> {
  const changes = new Map<string, DocumentFreshnessPathChange>();
  const verified = input.queued?.baseRevision ?? null;
  const after = input.queued?.headRevision ?? input.head;
  const changed = suspicionChangedPaths(input.queued);
  if (verified !== null && changed.length > 0) {
    const lookups = changed.flatMap((path) => [`${verified}:${path}`, `${after}:${path}`]);
    const objects = await gitDocumentStalenessPort(input.root).objectNames(lookups);
    for (const path of changed) {
      const before = objects.get(`${verified}:${path}`) ?? null;
      const afterObject = objects.get(`${after}:${path}`) ?? null;
      const removed = before !== null && afterObject === null;
      const rename = removed ? await renameTarget(input.root, path) : null;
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
    const rename = await renameTarget(input.root, path);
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
export async function suspicionNamedObjects(input: {
  root: string;
  head: string;
  queued: QueuedDocumentFreshnessSuspicion | undefined;
}): Promise<DocumentFreshnessNamedObject[]> {
  const paths = suspicionNamedPaths(input.queued);
  if (paths.length === 0) return [];
  const revision = input.queued?.headRevision ?? input.head;
  const objects = await gitDocumentStalenessPort(input.root).objectNames(
    paths.map((path) => `${revision}:${path}`),
  );
  return paths.map((path) => {
    const object = objects.get(`${revision}:${path}`) ?? null;
    return { path, objectHash: object === null ? null : sha256(object) };
  });
}

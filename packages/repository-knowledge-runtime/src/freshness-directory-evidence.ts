import {
  canonicalJson,
  freshnessEvidenceFileAllowed,
  freshnessEvidencePathAllowed,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  RENAME_DETECTION,
  sha256,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPathChange,
} from "@lervo/repository-knowledge";
import type { FreshnessEvidenceGap, FreshnessEvidenceGapReason } from "./freshness-evidence-gap.js";
import {
  FreshnessObjectKindError,
  freshnessGit,
  freshnessObject,
  freshnessObjects,
} from "./freshness-git-evidence.js";

export interface FreshnessDirectoryWitness {
  path: string;
  beforeTree: string | null;
  afterTree: string | null;
  examined: number;
  omitted: number;
  /** Additive (ADR-1070): the changed files below it whose bytes are never sent. */
  unread?: number;
  nextCursor: string | null;
}

/** What `git diff --name-status` tells of one changed file. */
interface ChangedFile {
  status: string;
  path: string;
  renamedTo: string | null;
}

/** The files of a `--name-status -z` listing, or null when it ends in the middle of one. */
function changedFiles(raw: string): ChangedFile[] | null {
  const files: ChangedFile[] = [];
  const fields = raw.split("\0");
  for (let index = 0; index < fields.length;) {
    const status = fields[index++]!;
    if (status === "") break;
    const path = fields[index++];
    const moved = /^[RC]/u.test(status) ? fields[index++] : null;
    if (path === undefined || moved === undefined) return null;
    files.push({ status, path, renamedTo: moved });
  }
  return files;
}

/** A moved file's change shows its bytes under both names, so both must be ones that may be sent. */
function sentUnderBothNames(file: { path: string; renamedTo: string | null }): boolean {
  return (
    freshnessEvidenceFileAllowed(file.path) &&
    (file.renamedTo === null || freshnessEvidenceFileAllowed(file.renamedTo))
  );
}

function disposition(status: string): DocumentFreshnessPathChange["disposition"] {
  if (status.startsWith("R")) return "renamed";
  if (status === "D") return "deleted";
  return status === "A" || status.startsWith("C") ? "added" : "modified";
}

/** The files' changes with their objects on both sides, read in batches (ADR-0606). */
async function directoryChanges(
  root: string,
  from: string,
  to: string,
  files: readonly ChangedFile[],
): Promise<DocumentFreshnessPathChange[]> {
  const before = await freshnessObjects(
    root,
    from,
    files.map((file) => file.path),
  );
  const after = await freshnessObjects(
    root,
    to,
    files.map((file) => file.renamedTo ?? file.path),
  );
  return files.map(({ status, path, renamedTo }) => ({
    path,
    renamedTo: status.startsWith("R") ? renamedTo : null,
    beforeHash: before.get(path)?.id ?? null,
    afterHash: status === "D" ? null : (after.get(renamedTo ?? path)?.id ?? null),
    disposition: disposition(status),
  }));
}

/**
 * The changed files behind a finding's connected paths, a changed directory as the files below it.
 * ADR-1070: at most as many as one witness binds. A gap says why a path has no observed change;
 * the evidence then cannot answer the finding.
 */
export async function expandFreshnessPathChanges(input: {
  repositoryRoot: string;
  finding: DocumentFreshnessFindingV1;
  cursor?: string;
}): Promise<{
  changes: DocumentFreshnessPathChange[];
  directories: FreshnessDirectoryWitness[];
  gaps: FreshnessEvidenceGap[];
}> {
  const { repositoryRoot: root, finding } = input;
  const changes = new Map<string, DocumentFreshnessPathChange>();
  const directories: FreshnessDirectoryWitness[] = [];
  const gaps: FreshnessEvidenceGap[] = [];
  let remaining = MAXIMUM_FRESHNESS_DEPENDENCY_PATHS;
  for (const change of finding.connectedPathChanges) {
    const missing = (reason: FreshnessEvidenceGapReason) =>
      gaps.push({ reason, path: change.path });
    if (!freshnessEvidencePathAllowed(change.path)) {
      missing("changed_path_not_readable");
      continue;
    }
    try {
      const before =
        finding.verifiedRevision === null
          ? null
          : await freshnessObject(root, finding.verifiedRevision, change.path);
      const after = await freshnessObject(
        root,
        finding.currentRevision,
        change.renamedTo ?? change.path,
      );
      if (before?.kind !== "tree" && after?.kind !== "tree") {
        if (!sentUnderBothNames(change)) {
          missing("changed_path_not_readable");
          continue;
        }
        if (remaining > 0) {
          changes.set(change.path, change);
          remaining -= 1;
        } else missing("too_many_changed_paths");
        continue;
      }
      if (finding.verifiedRevision === null) {
        missing("directory_without_verified_revision");
        continue;
      }
      const raw = await freshnessGit(root, [
        "diff",
        "--name-status",
        "-z",
        RENAME_DETECTION,
        finding.verifiedRevision,
        finding.currentRevision,
        "--",
        change.path,
        ...(change.renamedTo === null ? [] : [change.renamedTo]),
      ]);
      const listed = changedFiles(raw);
      if (listed === null) {
        missing("changed_path_unreadable");
        continue;
      }
      // Only files that may be read count toward the bound: the others never become evidence.
      const readable = listed.filter(sentUnderBothNames);
      if (readable.length === 0 && listed.length > 0) {
        missing("changed_path_not_readable");
        continue;
      }
      if (readable.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS) {
        missing("too_many_changed_paths");
        continue;
      }
      const children = await directoryChanges(
        root,
        finding.verifiedRevision,
        finding.currentRevision,
        readable,
      );
      const rank = (child: DocumentFreshnessPathChange) =>
        finding.references.some(
          (ref) => ref.target === child.path || ref.target === child.renamedTo,
        )
          ? 0
          : child.renamedTo !== null
            ? 1
            : 2;
      children.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
      const binding = sha256(canonicalJson([change.path, before?.id ?? null, after?.id ?? null]));
      const prefix = `${binding}:`;
      const offset = input.cursor?.startsWith(prefix)
        ? Number(input.cursor.slice(prefix.length))
        : 0;
      const start =
        Number.isSafeInteger(offset) && offset >= 0 && offset < children.length ? offset : 0;
      const selected = children.slice(start, start + remaining);
      for (const child of selected) changes.set(child.path, child);
      remaining -= selected.length;
      const omitted = children.length - selected.length;
      directories.push({
        path: change.path,
        beforeTree: before?.id ?? null,
        afterTree: after?.id ?? null,
        examined: listed.length,
        omitted,
        ...(readable.length === listed.length ? {} : { unread: listed.length - readable.length }),
        nextCursor:
          start + selected.length < children.length ? `${prefix}${start + selected.length}` : null,
      });
    } catch (error) {
      missing(
        error instanceof FreshnessObjectKindError
          ? "changed_path_not_file_or_directory"
          : "changed_path_unreadable",
      );
    }
  }
  return { changes: [...changes.values()], directories, gaps };
}

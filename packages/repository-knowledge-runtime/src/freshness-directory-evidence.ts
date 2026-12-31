import { inOneOrder } from "@lervo/name-order-contract";
import {
  canonicalJson,
  freshnessEvidenceFileAllowed,
  freshnessEvidencePathAllowed,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  MAXIMUM_JOINED_CHANGE_BYTES,
  RENAME_DETECTION,
  sha256,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPathChange,
} from "@lervo/repository-knowledge";
import {
  listedDirectoryChange,
  type FreshnessDirectoryListing,
} from "./freshness-directory-listing.js";
import type { FreshnessChangedFile as ChangedFile } from "./freshness-document-file-names.js";
import type { FreshnessEvidenceGap, FreshnessEvidenceGapReason } from "./freshness-evidence-gap.js";
import {
  FreshnessObjectKindError,
  freshnessGit,
  freshnessGitOrEmpty,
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
  /**
   * Additive (ADR-1134): one question cannot carry the changes below it whole, so this list tells
   * of them, and only the ones among the changed paths were read.
   */
  listing?: FreshnessDirectoryListing;
}

/**
 * ADR-1134: how the changed folders are told. A folder one question carries whole is, unless the
 * folders are too many to bind (`listed`), or their nearest changes do not fit one request beside
 * the list, which then goes with the changes of the files the document speaks of (`listed_named`).
 */
export type FreshnessFolders = "whole_when_they_fit" | "listed" | "listed_named";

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

/** What Git writes in place of the change of a file that is no text. */
const CHANGE_OF_NO_TEXT = /^Binary files .* differ$/mu;

/**
 * Whether one question cannot carry the change of a folder whole: it is larger, larger than Git
 * answers, or has a file that is no text, which a list counts and no diff tells.
 */
async function needsAList(
  root: string,
  finding: DocumentFreshnessFindingV1 & { verifiedRevision: string },
  folder: { path: string; renamedTo: string | null },
): Promise<boolean> {
  const diff = await freshnessGitOrEmpty(root, [
    ...["--literal-pathspecs", "diff", "--no-color", RENAME_DETECTION, "--unified=3"],
    // A deleted file's lines are never sent.
    "--irreversible-delete",
    ...[finding.verifiedRevision, finding.currentRevision, "--", folder.path],
    ...(folder.renamedTo === null ? [] : [folder.renamedTo]),
  ]);
  return (
    diff === "" ||
    Buffer.byteLength(diff) > MAXIMUM_JOINED_CHANGE_BYTES ||
    CHANGE_OF_NO_TEXT.test(diff)
  );
}

/**
 * The changed files behind a finding's connected paths, a changed directory as the files below it.
 * ADR-1070: at most as many as one witness binds. ADR-1134: a folder that one question cannot carry
 * whole is told by a list, with its nearest changes, unless `folders` says more. A gap says why a path has no observed change; the evidence then cannot answer the finding.
 */
export async function expandFreshnessPathChanges(input: {
  repositoryRoot: string;
  finding: DocumentFreshnessFindingV1;
  documentText: string;
  /** What an earlier answer to this question said it lacked. */
  lacked?: string;
  cursor?: string;
  folders?: FreshnessFolders;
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
      const { verifiedRevision } = finding;
      const changesOf = (files: readonly ChangedFile[]) =>
        directoryChanges(root, verifiedRevision, finding.currentRevision, files);
      const witness = {
        path: change.path,
        beforeTree: before?.id ?? null,
        afterTree: after?.id ?? null,
        examined: listed.length,
        ...(readable.length === listed.length ? {} : { unread: listed.length - readable.length }),
      };
      if (
        readable.length > 0 &&
        ((input.folders ?? "whole_when_they_fit") !== "whole_when_they_fit" ||
          readable.length > MAXIMUM_FRESHNESS_DEPENDENCY_PATHS ||
          (await needsAList(root, { ...finding, verifiedRevision }, change)))
      ) {
        const { near, listing } = await listedDirectoryChange({
          ...{ root, finding, verifiedRevision, path: change.path, changesOf },
          files: readable,
          changed: new Set(listed.flatMap((file) => [file.path, file.renamedTo ?? file.path])),
          documentText: input.documentText,
          lacked: input.lacked ?? "",
          onlyNamed: input.folders === "listed_named",
          room: remaining,
        });
        for (const child of near) changes.set(child.path, child);
        remaining -= near.length;
        directories.push({ ...witness, omitted: 0, nextCursor: null, listing });
        continue;
      }
      const children = await changesOf(readable);
      const rank = (child: DocumentFreshnessPathChange) =>
        finding.references.some(
          (ref) => ref.target === child.path || ref.target === child.renamedTo,
        )
          ? 0
          : child.renamedTo !== null
            ? 1
            : 2;
      children.sort((a, b) => rank(a) - rank(b) || inOneOrder(a.path, b.path));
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
        ...witness,
        omitted,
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

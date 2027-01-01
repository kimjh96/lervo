import type { CapturedRepositorySnapshot } from "@lervo/orchestrator";
import {
  canonicalJson,
  generatedKnowledgeDigest,
  recordedJudgmentsDigest,
  sha256,
  unrevisedScanInputsDigest,
} from "@lervo/repository-knowledge";

/** What a capture says of the moment an inspection describes. */
export type CapturedMoment = Pick<
  CapturedRepositorySnapshot,
  "revision" | "head" | "leftOut" | "files"
>;

/**
 * The moment of a repository that a knowledge inspection describes (ADR-0923). The revision names
 * the files it covers. A finding can also read the history of HEAD, what was judged of the
 * documents, and the generated knowledge, and a scan can read files the revision leaves out, so
 * equal revisions alone do not make two inspections answer the same.
 */
export interface InspectedMoment {
  /** The checkout that holds these files. */
  checkoutRoot: string;
  repositoryRevision: string;
  /** The files that revision names; an answer that no code text changes is asked for them. */
  files: CapturedMoment["files"];
  /** The commit HEAD names; null without one. */
  head: string | null;
  unrevisedInputs: UnrevisedInputs;
}

/** What an inspection reads outside the revision, or why it could not be told, which matches none. */
export type UnrevisedInputs = { digest: string } | { digest: null; error: unknown };

export async function inspectedMoment(
  root: string,
  captured: CapturedMoment,
  /** The checkout whose entry is asked about; its judgments and generated knowledge are what it read. */
  entryRoot = root,
): Promise<InspectedMoment> {
  return {
    checkoutRoot: root,
    repositoryRevision: captured.revision,
    files: captured.files,
    head: captured.head,
    unrevisedInputs: await Promise.all([
      unrevisedScanInputsDigest(root, captured.leftOut),
      recordedJudgmentsDigest(entryRoot),
      generatedKnowledgeDigest(entryRoot),
    ]).then(
      ([scanned, judged, generated]) => ({
        digest: sha256(canonicalJson({ scanned, judged, generated })),
      }),
      (error: unknown) => ({ digest: null, error }),
    ),
  };
}

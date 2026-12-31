import type { CapturedRepositorySnapshot } from "@lervo/orchestrator";
import { unrevisedScanInputsDigest } from "@lervo/repository-knowledge";

/** What a capture says of the moment an inspection describes. */
export type CapturedMoment = Pick<CapturedRepositorySnapshot, "revision" | "head" | "leftOut">;

/**
 * The moment of a repository that a knowledge inspection describes (ADR-0923). The revision names
 * the files it covers. A finding can also read the history of HEAD, and a scan can read files the
 * revision leaves out, so equal revisions alone do not make two inspections answer the same.
 */
export interface InspectedMoment {
  repositoryRevision: string;
  /** The commit HEAD names; null without one. */
  head: string | null;
  unrevisedInputs: UnrevisedInputs;
}

/** What a scan reads outside the revision, or why that could not be told, which matches none. */
export type UnrevisedInputs = { digest: string } | { digest: null; error: unknown };

export async function inspectedMoment(
  root: string,
  captured: CapturedMoment,
): Promise<InspectedMoment> {
  return {
    repositoryRevision: captured.revision,
    head: captured.head,
    unrevisedInputs: await unrevisedScanInputsDigest(root, captured.leftOut).then(
      (digest) => ({ digest }),
      (error: unknown) => ({ digest: null, error }),
    ),
  };
}

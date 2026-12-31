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
  /** What a scan reads outside the revision; null when it could not be told, and matches none. */
  unrevisedInputsDigest: string | null;
}

export async function inspectedMoment(
  root: string,
  captured: CapturedMoment,
): Promise<InspectedMoment> {
  return {
    repositoryRevision: captured.revision,
    head: captured.head,
    unrevisedInputsDigest: await unrevisedScanInputsDigest(root, captured.leftOut),
  };
}

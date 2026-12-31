import { EvidenceWhenCited } from "@lervo/repository-knowledge";

/** The evidence of a project that recorded none. */
export function noEvidence(root: string): EvidenceWhenCited {
  return new EvidenceWhenCited(root, () => Promise.resolve([]));
}

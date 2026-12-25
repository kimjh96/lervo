import { sha256, stableId } from "./integrity.js";
import type { RepositorySource, RepositorySupplementalSource } from "./types.js";

/** A supplemental evidence source breaks its contract, apart from colliding with another path. */
export function supplementalSourceMalformed(supplemental: RepositorySupplementalSource): boolean {
  return (
    !/^@(?:verification|event)\/[a-z][a-z0-9_]{2,150}$/u.test(supplemental.path) ||
    supplemental.content.includes("\0") ||
    !/^[a-z][a-z0-9._+-]{2,127}$/u.test(supplemental.adapter) ||
    supplemental.locator.length === 0 ||
    supplemental.locator.length > 300 ||
    supplemental.title.length === 0 ||
    supplemental.title.length > 300 ||
    (supplemental.kind === "verification_result" && supplemental.unitKind !== "verification") ||
    (supplemental.kind === "execution_event" && supplemental.unitKind !== "event")
  );
}

/** The source a supplemental evidence source stands for, with its whole text. */
export function supplementalRepositorySource(
  projectId: string,
  supplemental: RepositorySupplementalSource,
): RepositorySource & { content: string; contentHash: string } {
  return {
    sourceId: stableId("src", { projectId, path: supplemental.path }),
    path: supplemental.path,
    kind: supplemental.kind,
    status: "included",
    classification: supplemental.classification,
    byteCount: Buffer.byteLength(supplemental.content),
    contentHash: sha256(supplemental.content),
    content: supplemental.content,
    origin: supplemental.origin,
  };
}

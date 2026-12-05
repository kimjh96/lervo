import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { documentFreshnessLineHash } from "./document-freshness-commit-check.js";
import {
  openDocumentFreshnessSuspicions,
  type OpenDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  settleDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-store.js";
import { sha256 } from "./integrity.js";

export type DocumentFreshnessConfirmation =
  | { status: "confirmed"; suspicionSetId: string; documentHash: string }
  | { status: "not_suspect" }
  | { status: "document_missing" };

/** The open suspicions an agent can settle, one per document. */
export async function listOpenDocumentFreshnessSuspicions(
  root: string,
): Promise<OpenDocumentFreshnessSuspicion[]> {
  return openDocumentFreshnessSuspicions(await readDocumentFreshnessSuspicionSets(root));
}

/**
 * ADR-0716 section 4: records the agent's statement that a suspect document still holds, bound to
 * its session and the document hash, with the text hash of each line naming a reason's target so
 * pointer edges can learn from it. A confirmation is unverified; nothing checks it.
 */
export async function confirmDocumentFreshnessSuspicion(input: {
  /** The checkout whose document is confirmed. */
  root: string;
  /** Where suspicion state lives; defaults to `root`. */
  stateRoot?: string;
  documentPath: string;
  /** `sha256` of the provider session, or null for a person's or an unmanaged confirmation. */
  sessionDigest: string | null;
  now: Date;
}): Promise<DocumentFreshnessConfirmation> {
  const stateRoot = input.stateRoot ?? input.root;
  const open = (await listOpenDocumentFreshnessSuspicions(stateRoot)).find(
    (item) => item.document.documentPath === input.documentPath,
  );
  if (open === undefined) return { status: "not_suspect" };
  let bytes: Buffer;
  try {
    bytes = await readFile(resolve(input.root, input.documentPath));
  } catch {
    return { status: "document_missing" };
  }
  const content = bytes.toString("utf8");
  const documentHash = sha256(bytes);
  const lines = open.document.reasons.flatMap((reason) => {
    const lineHash = reason.line > 0 ? documentFreshnessLineHash(content, reason.line) : null;
    return lineHash === null ? [] : [{ target: reason.target, lineHash }];
  });
  const settled = await settleDocumentFreshnessSuspicion(stateRoot, input.now, input.documentPath, {
    settlement: "confirmed",
    documentHash,
    occurredAt: input.now.toISOString(),
    ...(input.sessionDigest === null ? {} : { sessionDigest: input.sessionDigest }),
    lines,
  });
  return settled === null
    ? { status: "not_suspect" }
    : { status: "confirmed", suspicionSetId: settled, documentHash };
}

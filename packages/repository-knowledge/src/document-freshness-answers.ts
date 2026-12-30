import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  committedPathStates,
  documentFreshnessPathWithin,
  type DocumentFreshnessPathState,
  workingPathStates,
} from "./document-freshness-path-state.js";
import { suspicionReasonPaths } from "./document-freshness-resident-order.js";
import {
  documentFreshnessEntryQueued,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspectDocument,
} from "./document-freshness-suspicion-queue.js";
import {
  documentFreshnessSuspicionActionable,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import { sha256 } from "./integrity.js";

/**
 * ADR-1064: which queued suspicions an agent already answered. A confirmation answers a reason when
 * the document holds the bytes that were confirmed and everything the reason names holds what it
 * held then. Content decides, not time: a question the resident recorded after the confirmation is
 * answered, and one about another target, or about a target that changed since, is not.
 */

/** The paths behind a suspicion's reasons, without those below another of them. */
export function confirmedPaths(
  suspicion: Pick<DocumentFreshnessSuspicion, "documentPath" | "reasons">,
): string[] {
  const paths = [
    ...new Set(
      suspicion.reasons.flatMap(
        (reason) => suspicionReasonPaths(suspicion.documentPath, reason) ?? [],
      ),
    ),
  ].sort();
  return paths.filter(
    (path) => !paths.some((other) => other !== path && documentFreshnessPathWithin(path, other)),
  );
}

/** What every path behind a suspicion's reasons holds in the confirming checkout's working tree. */
export async function confirmedPathStates(
  root: string,
  suspicion: DocumentFreshnessSuspicion,
): Promise<DocumentFreshnessPathState[]> {
  return workingPathStates(root, confirmedPaths(suspicion));
}

interface Confirmation {
  documentHash: string;
  occurredAt: string;
  sessionDigest?: string;
  paths: readonly DocumentFreshnessPathState[];
}

/** Marks what the confirmations answer in sets; the sets it leaves alone come back as they were. */
export type DocumentFreshnessAnswerMarker = (
  sets: readonly DocumentFreshnessSuspicionSetV1[],
) => DocumentFreshnessSuspicionSetV1[];

function confirmationsByDocument(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
): Map<string, Confirmation[]> {
  const byDocument = new Map<string, Confirmation[]>();
  for (const set of sets)
    for (const { documentPath, settlement } of set.documents) {
      if (settlement?.settlement !== "confirmed" || settlement.documentHash === null) continue;
      if (settlement.confirmedPaths == null) continue;
      const { documentHash, occurredAt, sessionDigest, confirmedPaths } = settlement;
      byDocument.set(documentPath, [
        ...(byDocument.get(documentPath) ?? []),
        {
          documentHash,
          occurredAt,
          ...(sessionDigest === undefined ? {} : { sessionDigest }),
          paths: confirmedPaths,
        },
      ]);
    }
  return byDocument;
}

function markDocument(
  document: DocumentFreshnessSuspectDocument,
  confirmations: readonly Confirmation[],
): DocumentFreshnessSuspectDocument {
  let last: Confirmation | null = null;
  const reasons = document.reasons.map((reason) => {
    if (reason.answeredAt !== undefined) return reason;
    const paths = suspicionReasonPaths(document.documentPath, reason);
    if (paths === null) return reason;
    const answer = confirmations.find((confirmation) =>
      paths.every((path) =>
        confirmation.paths.some((held) => documentFreshnessPathWithin(path, held.path)),
      ),
    );
    if (answer === undefined) return reason;
    if (last === null || last.occurredAt < answer.occurredAt) last = answer;
    return { ...reason, answeredAt: answer.occurredAt };
  });
  if (last === null) return document;
  const marked = { ...document, reasons };
  if (documentFreshnessSuspicionActionable(marked)) return marked;
  const { documentHash, occurredAt, sessionDigest } = last as Confirmation;
  return {
    ...marked,
    settlement: {
      settlement: "confirmed",
      documentHash,
      occurredAt,
      ...(sessionDigest === undefined ? {} : { sessionDigest }),
    },
  };
}

/**
 * Reads what the queued documents and the confirmed paths hold at `head` once, and returns the
 * marker for them. Reads no Git when no confirmation speaks about a queued document's bytes.
 */
export async function documentFreshnessAnswers(input: {
  root: string;
  head: string;
  now: Date;
  /** The sets whose queued entries ask. */
  asked: readonly DocumentFreshnessSuspicionSetV1[];
  /** The sets that hold the agents' confirmations. */
  answered: readonly DocumentFreshnessSuspicionSetV1[];
}): Promise<DocumentFreshnessAnswerMarker> {
  const { root, head, now } = input;
  const all = confirmationsByDocument(input.answered);
  const asks = (set: DocumentFreshnessSuspicionSetV1, document: DocumentFreshnessSuspectDocument) =>
    documentFreshnessEntryQueued(set, document, now) &&
    documentFreshnessSuspicionActionable(document);
  const candidates = new Map<string, Confirmation[]>();
  for (const set of input.asked)
    for (const document of set.documents) {
      const path = document.documentPath;
      if (candidates.has(path) || !all.has(path) || !asks(set, document)) continue;
      const bytes = await readFile(resolve(root, path)).catch(() => null);
      const hash = bytes === null ? null : sha256(bytes);
      candidates.set(
        path,
        all.get(path)!.filter((confirmation) => confirmation.documentHash === hash),
      );
    }
  const paths = new Set(
    [...candidates.values()].flat().flatMap(({ paths: held }) => held.map(({ path }) => path)),
  );
  const current = new Map(
    (await committedPathStates(root, head, [...paths].sort())).map(({ path, state }) => [
      path,
      state,
    ]),
  );
  const standing = new Map(
    [...candidates].map(([path, confirmations]) => [
      path,
      confirmations.map((confirmation) => ({
        ...confirmation,
        paths: confirmation.paths.filter(({ path: held, state }) => current.get(held) === state),
      })),
    ]),
  );
  return (sets) =>
    sets.map((set) => {
      const documents = set.documents.map((document) => {
        const confirmations = standing.get(document.documentPath) ?? [];
        return confirmations.length > 0 && asks(set, document)
          ? markDocument(document, confirmations)
          : document;
      });
      return documents.some((document, index) => document !== set.documents[index])
        ? { ...set, documents }
        : set;
    });
}

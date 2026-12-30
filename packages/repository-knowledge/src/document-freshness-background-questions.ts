import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { confirmedPathStates } from "./document-freshness-answers.js";
import {
  answeredQuestions,
  readSettledFreshnessAnswers,
} from "./document-freshness-assessment-store.js";
import {
  gitBlobNames,
  openSuspicions,
  raisedRevisions,
} from "./document-freshness-joined-suspicion.js";
import {
  documentFreshnessCheckoutDigest,
  documentFreshnessRecord,
} from "./document-freshness-kind.js";
import { suspicionReasonPaths } from "./document-freshness-resident-order.js";
import {
  documentFreshnessSuspicionSetId,
  MAXIMUM_SUSPECT_DOCUMENTS,
  MAXIMUM_SUSPICION_REASONS,
  queuedDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspectDocument,
  type DocumentFreshnessSuspicionSettlement,
  type DocumentFreshnessSuspicionSetV1,
  type QueuedDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionStore,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import type { DocumentFreshnessSuspicionEvidence } from "./document-freshness-suspicion.js";
import { canonicalJson, sha256 } from "./integrity.js";

/**
 * ADR-1137: the questions the background asks from a knowledge store view, for an agent to read
 * and answer. An answer is a confirmation in the checkout's store (ADR-1064), kept apart from the
 * suspicions the checkout's own gates raised: it settles none of those.
 */

/** What the background asks about one living document, each reason once, newest first. */
export interface BackgroundFreshnessQuestion {
  documentPath: string;
  reasons: DocumentFreshnessSuspicionEvidence[];
}

/** A living document's bytes; one that cannot be read is told apart from one that is gone. */
async function documentBytes(path: string): Promise<Buffer | "missing" | "unreadable"> {
  try {
    return await readFile(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    return ["ENOENT", "ENOTDIR"].includes(code) ? "missing" : "unreadable";
  }
}

const reasonKey = ({ reason, target, line, via }: DocumentFreshnessSuspicionEvidence) =>
  canonicalJson([reason, target, line, via]);

/**
 * The document's open question in the view, or null. A document that is gone asks nothing; one that
 * cannot be read is asked about for every reason, because nothing says which are settled.
 */
async function openQuestion(
  viewRoot: string,
  documentPath: string,
  suspicions: readonly QueuedDocumentFreshnessSuspicion[],
  read: {
    revisions: Awaited<ReturnType<typeof raisedRevisions>>;
    settled: NonNullable<Awaited<ReturnType<typeof readSettledFreshnessAnswers>>>;
  },
): Promise<BackgroundFreshnessQuestion | null> {
  const bytes = await documentBytes(resolve(viewRoot, documentPath));
  if (bytes === "missing") return null;
  let open = suspicions;
  if (bytes !== "unreadable") {
    const documentHash = sha256(bytes);
    open = openSuspicions({
      suspicions,
      revisions: read.revisions,
      document: { documentHash, blobNames: gitBlobNames(bytes) },
      answered: answeredQuestions(read.settled, documentPath, documentHash),
    });
  }
  if (open.length === 0) return null;
  const reasons = new Map(
    open.flatMap(({ document }) => document.reasons).map((reason) => [reasonKey(reason), reason]),
  );
  return { documentPath, reasons: [...reasons.values()] };
}

/**
 * The questions still open in the view's queue, by path; null when a store that decides them could
 * not be read. It writes nothing: the suspicions of commits the resident has not checked yet, and
 * the links and code names only the stage's own observation finds, are not among them.
 */
export async function listBackgroundFreshnessQuestions(input: {
  /** The knowledge store view the resident asks from. */
  viewRoot: string;
  recordRoots: readonly string[];
  /** Only these documents' questions. */
  documentPaths?: readonly string[];
  now: Date;
}): Promise<BackgroundFreshnessQuestion[] | null> {
  const { viewRoot, documentPaths } = input;
  const store = await readDocumentFreshnessSuspicionStore(viewRoot);
  if (store.unreadable !== null) return null;
  const queued = queuedDocumentFreshnessSuspicions(store.sets, input.now).filter(
    ({ document }) =>
      (documentPaths === undefined || documentPaths.includes(document.documentPath)) &&
      !documentFreshnessRecord(document.documentPath, input.recordRoots),
  );
  if (queued.length === 0) return [];
  const settled = await readSettledFreshnessAnswers(viewRoot);
  if (settled === null) return null;
  const revisions = await raisedRevisions(viewRoot, queued);
  const byDocument = new Map<string, QueuedDocumentFreshnessSuspicion[]>();
  for (const suspicion of queued) {
    const path = suspicion.document.documentPath;
    byDocument.set(path, [...(byDocument.get(path) ?? []), suspicion]);
  }
  const questions = await Promise.all(
    [...byDocument].map(([path, suspicions]) =>
      openQuestion(viewRoot, path, suspicions, { revisions, settled }),
    ),
  );
  return questions.filter((question) => question !== null);
}

/** What became of one document an agent confirmed for the background. */
export type BackgroundFreshnessConfirmation = { documentPath: string } & (
  | {
      status: "confirmed";
      documentHash: string;
      /** `unreadable`: nothing says what the paths held, so the background asks again. */
      confirmedPaths: "recorded" | "unreadable";
      reasons: DocumentFreshnessSuspicionEvidence[];
      /** Reasons that name no path, such as a removed command: no confirmation answers them. */
      stillAsked: number;
    }
  | { status: "not_asked" }
  | { status: "document_missing" }
  | { status: "document_unreadable" }
);

/** One entry for each `MAXIMUM_SUSPICION_REASONS` of the question; a set holds a document once. */
async function answeredEntries(
  root: string,
  { documentPath, reasons }: BackgroundFreshnessQuestion,
  settlement: Omit<DocumentFreshnessSuspicionSettlement, "confirmedPaths">,
): Promise<DocumentFreshnessSuspectDocument[]> {
  const entries: DocumentFreshnessSuspectDocument[] = [];
  for (let start = 0; start < reasons.length; start += MAXIMUM_SUSPICION_REASONS) {
    const part = {
      documentPath,
      summary: false,
      reasons: reasons.slice(start, start + MAXIMUM_SUSPICION_REASONS),
    };
    entries.push({
      ...part,
      reasons: part.reasons.map((reason) => ({ ...reason, answeredAt: settlement.occurredAt })),
      settlement: {
        ...settlement,
        confirmedPaths: await confirmedPathStates(root, part).catch(() => null),
      },
    });
  }
  return entries;
}

/** The entries in as few sets as hold them, each document once in a set. */
function answeredSets(
  entries: readonly DocumentFreshnessSuspectDocument[],
  occurredAt: string,
  checkoutDigest: string,
): DocumentFreshnessSuspicionSetV1[] {
  const groups: DocumentFreshnessSuspectDocument[][] = [];
  for (const entry of entries) {
    const group = groups.find(
      (held) =>
        held.length < MAXIMUM_SUSPECT_DOCUMENTS &&
        held.every(({ documentPath }) => documentPath !== entry.documentPath),
    );
    if (group === undefined) groups.push([entry]);
    else group.push(entry);
  }
  return groups.map((documents) => {
    const changeDigest = sha256(
      canonicalJson(documents.map((entry) => [entry.documentPath, entry.reasons.map(reasonKey)])),
    );
    return {
      schemaVersion: 1,
      suspicionSetId: documentFreshnessSuspicionSetId({
        ...{ changeDigest, occurredAt, point: "resident", checkoutDigest },
      }),
      enforcementPoint: "resident",
      ...{ changeDigest, baseRevision: null, headRevision: null, workId: null, occurredAt },
      ...{ documents, truncatedCount: 0, checkoutDigest },
    };
  });
}

/**
 * Records the agent's statement that each document holds for everything the background asks about
 * it; null when what it asks could not be read. Every recorded reason is an answered one, so an
 * entry decides nothing in the checkout's store: a suspicion a gate or a turn raised there stays
 * open. It keeps no line hashes, because the lines were read in the view and pointer edges learn
 * from the checkout's.
 */
export async function confirmBackgroundFreshnessQuestions(input: {
  viewRoot: string;
  recordRoots: readonly string[];
  /** The checkout whose documents are confirmed. */
  root: string;
  /** Where the checkout's suspicion state lives. */
  stateRoot: string;
  documentPaths: readonly string[];
  /** `sha256` of the provider session, or null for a person's or an unmanaged confirmation. */
  sessionDigest: string | null;
  now: Date;
}): Promise<BackgroundFreshnessConfirmation[] | null> {
  const { root, stateRoot, sessionDigest, now } = input;
  const questions = await listBackgroundFreshnessQuestions(input);
  if (questions === null) return null;
  const occurredAt = now.toISOString();
  const entries: DocumentFreshnessSuspectDocument[] = [];
  const answers: BackgroundFreshnessConfirmation[] = [];
  for (const documentPath of new Set(input.documentPaths)) {
    const question = questions.find((asked) => asked.documentPath === documentPath);
    if (question === undefined) {
      answers.push({ documentPath, status: "not_asked" });
      continue;
    }
    const bytes = await documentBytes(resolve(root, documentPath));
    if (typeof bytes === "string") {
      answers.push({ documentPath, status: `document_${bytes}` });
      continue;
    }
    const documentHash = sha256(bytes);
    const answered = await answeredEntries(root, question, {
      ...{ settlement: "confirmed", documentHash, occurredAt },
      ...(sessionDigest === null ? {} : { sessionDigest }),
    });
    entries.push(...answered);
    const { reasons } = question;
    answers.push({
      ...{ documentPath, status: "confirmed", documentHash, reasons },
      confirmedPaths: answered.every(({ settlement }) => settlement?.confirmedPaths != null)
        ? "recorded"
        : "unreadable",
      stillAsked: reasons.filter((reason) => suspicionReasonPaths(documentPath, reason) === null)
        .length,
    });
  }
  const sets = answeredSets(entries, occurredAt, documentFreshnessCheckoutDigest(root));
  if (sets.length > 0)
    await updateDocumentFreshnessSuspicionSets(stateRoot, now, (kept) => [...kept, ...sets]);
  return answers;
}

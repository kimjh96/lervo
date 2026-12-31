import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitBlobNames } from "./git-blob-name.js";
import { confirmedPaths } from "./document-freshness-answers.js";
import {
  answeredQuestions,
  readSettledFreshnessAnswers,
} from "./document-freshness-assessment-store.js";
import { openSuspicions, raisedRevisions } from "./document-freshness-joined-suspicion.js";
import {
  documentFreshnessCheckoutDigest,
  documentFreshnessRecord,
} from "./document-freshness-kind.js";
import {
  committedPathStates,
  documentFreshnessPathWithin,
  type DocumentFreshnessPathState,
  workingPathStates,
} from "./document-freshness-path-state.js";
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
 * and answer. A question is about what the view holds, which can differ from the agent's checkout,
 * so its ID stands for exactly that content and an answer names the ID. The answer is a
 * confirmation in the checkout's store (ADR-1064), kept apart from the suspicions the checkout's
 * own gates raised: it settles none of those.
 */

/** What the background asks about one living document, each reason once, newest first. */
export interface BackgroundFreshnessQuestion {
  /** Null when the document cannot be read in the view: then nothing says what an answer is for. */
  questionId: string | null;
  documentPath: string;
  reasons: DocumentFreshnessSuspicionEvidence[];
}

/** An open question with what the view holds for it. */
interface HeldQuestion extends BackgroundFreshnessQuestion {
  documentHash: string | null;
  /** What each path the reasons name holds at the view's HEAD. */
  paths: DocumentFreshnessPathState[];
}

const QUESTION_ID = /^kfq_[0-9a-f]{16}$/u;

export const isBackgroundFreshnessQuestionId = (value: string): boolean => QUESTION_ID.test(value);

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
): Promise<Omit<HeldQuestion, "questionId" | "paths"> | null> {
  const bytes = await documentBytes(resolve(viewRoot, documentPath));
  if (bytes === "missing") return null;
  let open = suspicions;
  const documentHash = bytes === "unreadable" ? null : sha256(bytes);
  if (bytes !== "unreadable" && documentHash !== null)
    open = openSuspicions({
      suspicions,
      revisions: read.revisions,
      document: { documentHash, blobNames: gitBlobNames(bytes) },
      answered: answeredQuestions(read.settled, documentPath, documentHash),
    });
  if (open.length === 0) return null;
  const reasons = new Map(
    open.flatMap(({ document }) => document.reasons).map((reason) => [reasonKey(reason), reason]),
  );
  return { documentPath, documentHash, reasons: [...reasons.values()] };
}

/** The questions still open in the view's queue, by path; null when a store that decides them could not be read. */
async function openQuestions(input: {
  viewRoot: string;
  recordRoots: readonly string[];
  now: Date;
}): Promise<HeldQuestion[] | null> {
  const { viewRoot } = input;
  const store = await readDocumentFreshnessSuspicionStore(viewRoot);
  if (store.unreadable !== null) return null;
  const queued = queuedDocumentFreshnessSuspicions(store.sets, input.now).filter(
    ({ document }) => !documentFreshnessRecord(document.documentPath, input.recordRoots),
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
  const open = (
    await Promise.all(
      [...byDocument].map(([path, suspicions]) =>
        openQuestion(viewRoot, path, suspicions, { revisions, settled }),
      ),
    )
  ).filter((question) => question !== null);
  const named = [...new Set(open.flatMap(confirmedPaths))].sort();
  const states = new Map(
    (await committedPathStates(viewRoot, "HEAD", named)).map((held) => [held.path, held]),
  );
  return open.map((question) => {
    const { documentPath, documentHash, reasons } = question;
    const paths = confirmedPaths(question).map((path) => states.get(path)!);
    const asked = canonicalJson([documentPath, documentHash, reasons.map(reasonKey).sort(), paths]);
    const questionId = documentHash === null ? null : `kfq_${sha256(asked).slice(7, 7 + 16)}`;
    return { ...question, questionId, paths };
  });
}

/** One question, and where the checkout holds something else than the view it is asked from. */
export interface ListedBackgroundFreshnessQuestion extends BackgroundFreshnessQuestion {
  /** The document or the named paths that differ; null when the checkout could not be read. */
  differs: string[] | null;
}

/**
 * The questions still open in the view's queue, by path; null when a store that decides them could
 * not be read. It writes nothing. The suspicions of commits the resident has not checked yet, and
 * the links and code names only the stage's own observation finds, are not among them.
 */
export async function listBackgroundFreshnessQuestions(input: {
  /** The knowledge store view the resident asks from. */
  viewRoot: string;
  recordRoots: readonly string[];
  /** The agent's checkout, which can hold other content than the view. */
  root: string;
  now: Date;
}): Promise<ListedBackgroundFreshnessQuestion[] | null> {
  const questions = await openQuestions(input);
  if (questions === null) return null;
  const named = [...new Set(questions.flatMap(({ paths }) => paths.map(({ path }) => path)))];
  const here = await workingPathStates(input.root, named.sort())
    .then((states) => new Map(states.map(({ path, state }) => [path, state])))
    .catch(() => null);
  return Promise.all(
    questions.map(async ({ questionId, documentPath, documentHash, reasons, paths }) => {
      const bytes = await documentBytes(resolve(input.root, documentPath));
      const same = typeof bytes !== "string" && sha256(bytes) === documentHash;
      const differs =
        here === null || bytes === "unreadable"
          ? null
          : [
              ...(same ? [] : [documentPath]),
              ...paths
                .filter(({ path, state }) => here.get(path) !== state)
                .map(({ path }) => path),
            ];
      return { questionId, documentPath, reasons, differs };
    }),
  );
}

/** What became of one question an agent answered. */
export type BackgroundFreshnessConfirmation = { questionId: string } & (
  | {
      status: "confirmed";
      documentPath: string;
      reasons: DocumentFreshnessSuspicionEvidence[];
      /** Reasons that name no path, such as a removed command: no confirmation answers them. */
      stillAsked: number;
    }
  | { status: "not_asked" }
  /** The store did not keep the answer, so the background asks again. */
  | { status: "not_kept"; documentPath: string }
);

/** One entry for each `MAXIMUM_SUSPICION_REASONS` of the question; a set holds a document once. */
function answeredEntries(
  { documentPath, documentHash, reasons, paths }: HeldQuestion,
  answer: Pick<DocumentFreshnessSuspicionSettlement, "occurredAt" | "sessionDigest">,
): DocumentFreshnessSuspectDocument[] {
  const entries: DocumentFreshnessSuspectDocument[] = [];
  for (let start = 0; start < reasons.length; start += MAXIMUM_SUSPICION_REASONS) {
    const some = reasons.slice(start, start + MAXIMUM_SUSPICION_REASONS);
    const named = confirmedPaths({ documentPath, reasons: some });
    entries.push({
      documentPath,
      summary: false,
      reasons: some.map((reason) => ({ ...reason, answeredAt: answer.occurredAt })),
      settlement: {
        settlement: "confirmed",
        documentHash,
        confirmedPaths: paths.filter(({ path }) =>
          named.some((name) => documentFreshnessPathWithin(name, path)),
        ),
        ...answer,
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
 * Records the agent's statement that the document of each question holds for everything the
 * question asks; null when the questions could not be read. The answer is bound to what the view
 * held when the question was listed: one whose document, reasons, or named paths changed since has
 * another ID and is not answered. Every recorded reason is an answered one, so an entry decides
 * nothing in the checkout's store: a suspicion a gate or a turn raised there stays open. It keeps
 * no line hashes, because the lines were read in the view and pointer edges learn from the
 * checkout's.
 */
export async function confirmBackgroundFreshnessQuestions(input: {
  viewRoot: string;
  recordRoots: readonly string[];
  /** The checkout the answer is given in. */
  root: string;
  /** Where the checkout's suspicion state lives. */
  stateRoot: string;
  questionIds: readonly string[];
  /** `sha256` of the provider session, or null for a person's or an unmanaged confirmation. */
  sessionDigest: string | null;
  now: Date;
}): Promise<BackgroundFreshnessConfirmation[] | null> {
  const { root, stateRoot, sessionDigest, now } = input;
  const questions = await openQuestions(input);
  if (questions === null) return null;
  const occurredAt = now.toISOString();
  const entries: DocumentFreshnessSuspectDocument[] = [];
  const answers = [...new Set(input.questionIds)].map((questionId) => {
    const question = questions.find((asked) => asked.questionId === questionId);
    if (question === undefined) return { questionId, status: "not_asked" as const };
    entries.push(
      ...answeredEntries(question, {
        occurredAt,
        ...(sessionDigest === null ? {} : { sessionDigest }),
      }),
    );
    const { documentPath, reasons } = question;
    const stillAsked = reasons.filter(
      (reason) => suspicionReasonPaths(documentPath, reason) === null,
    ).length;
    return { questionId, status: "confirmed" as const, documentPath, reasons, stillAsked };
  });
  const sets = answeredSets(entries, occurredAt, documentFreshnessCheckoutDigest(root));
  if (sets.length === 0) return answers;
  const stored = await updateDocumentFreshnessSuspicionSets(stateRoot, now, (kept) => [
    ...kept,
    ...sets,
  ]);
  const kept = new Set(stored.sets.map(({ suspicionSetId }) => suspicionSetId));
  const lost = new Set(
    sets
      .filter(({ suspicionSetId }) => !kept.has(suspicionSetId))
      .flatMap(({ documents }) => documents.map(({ documentPath }) => documentPath)),
  );
  return answers.map((answer) =>
    answer.status === "confirmed" && lost.has(answer.documentPath)
      ? {
          questionId: answer.questionId,
          status: "not_kept" as const,
          documentPath: answer.documentPath,
        }
      : answer,
  );
}

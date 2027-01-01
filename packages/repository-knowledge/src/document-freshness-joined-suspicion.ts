import {
  documentFreshnessQuestionAnswers,
  type DocumentFreshnessQuestion,
} from "./document-freshness-assessment.js";
import { suspicionChangedPaths } from "./document-freshness-queued-findings.js";
import { documentFreshnessReasonAsks } from "./document-freshness-suspicion.js";
import type { AskGit } from "./kept-git-answers.js";
import { existingCommits, residentGit } from "./document-freshness-resident-git.js";
import {
  MAXIMUM_SUSPICION_REASONS,
  type QueuedDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import { canonicalJson } from "./integrity.js";

/**
 * ADR-1125: which of the suspicions that wait for one document are still open, and the one question
 * that asks them together. The suspicions of a document come newest first.
 */

/**
 * The most bytes of change one question joins. A request has room for 80 KiB of evidence, 12 KiB
 * of it for related documents, and a finding whose evidence was cut is never sent, so a suspicion
 * that needs more waits for a question of its own instead of holding the others back. A folder whose
 * changes are larger is told by a list (ADR-1134).
 */
export const MAXIMUM_JOINED_CHANGE_BYTES = 64 * 1024;

const raisedLookup = ({ headRevision, document }: QueuedDocumentFreshnessSuspicion) =>
  headRevision === null ? null : `${headRevision}:${document.documentPath}`;

/** What Git still holds of the revisions the waiting suspicions were raised between. */
export interface RaisedRevisions {
  /** The object name of a suspicion's document at the suspicion's revision, or null when gone. */
  documents: ReadonlyMap<string, string | null>;
  /** The revisions that are still there: a view's commits can be pruned. */
  commits: ReadonlySet<string>;
}

/**
 * Asks Git twice for every waiting suspicion of an observation, however many wait. A failed lookup
 * fails the observation, which the stage then reports as unavailable: it is no answer.
 */
export async function raisedRevisions(
  root: string,
  suspicions: Iterable<QueuedDocumentFreshnessSuspicion>,
): Promise<RaisedRevisions> {
  const all = [...suspicions];
  const present = (values: ReadonlyArray<string | null>) =>
    [...new Set(values)].filter((value) => value !== null);
  const lookups = present(all.map(raisedLookup));
  return {
    documents:
      lookups.length === 0 ? new Map() : await gitDocumentStalenessPort(root).objectNames(lookups),
    commits: await existingCommits(
      root,
      present(all.flatMap(({ baseRevision, headRevision }) => [baseRevision, headRevision])),
    ),
  };
}

/**
 * ADR-0716: a queued suspicion is settled when the document was updated after the change that
 * raised it (its bytes differ from those at the change's revision, or from the settled hash), or
 * when a verified no-change assessment of the current bytes answered it (ADR-1117). When neither
 * the revision nor a settled hash gives the earlier bytes, the suspicion stays open. Of one whose
 * reasons were asked apart, only the reasons without an answer stay open (ADR-1134).
 */
export function openSuspicions(input: {
  suspicions: readonly QueuedDocumentFreshnessSuspicion[];
  revisions: RaisedRevisions;
  document: { documentHash: string; blobNames: readonly string[] };
  /** The questions the kept answers to these document bytes answered. */
  answered: readonly DocumentFreshnessQuestion[];
}): QueuedDocumentFreshnessSuspicion[] {
  const { documentHash, blobNames } = input.document;
  return input.suspicions.flatMap((suspicion) => {
    const { occurredAt, document } = suspicion;
    const object = input.revisions.documents.get(raisedLookup(suspicion) ?? "") ?? null;
    const settledHash = document.settlement?.documentHash ?? null;
    const updated =
      object === null
        ? settledHash !== null && settledHash !== documentHash
        : !blobNames.includes(object);
    const answers = (reasons: typeof document.reasons) =>
      input.answered.some((question) =>
        documentFreshnessQuestionAnswers(question, { raisedAt: occurredAt, reasons }),
      );
    if (updated || answers(document.reasons)) return [];
    // A reason that asks nothing is answered by any answer, so it goes only with the last that asks.
    const asks = document.reasons.filter(({ reason }) => documentFreshnessReasonAsks(reason));
    const open = asks.filter((reason) => !answers([reason]));
    if (open.length === asks.length) return [suspicion];
    if (open.length === 0) return [];
    const reasons = document.reasons.filter(
      (reason) => open.includes(reason) || !asks.includes(reason),
    );
    return [{ ...suspicion, document: { ...document, reasons } }];
  });
}

/** `open` as one suspicion: from before the oldest change to after the newest, for every reason. */
function joined(
  open: readonly [QueuedDocumentFreshnessSuspicion, ...QueuedDocumentFreshnessSuspicion[]],
): QueuedDocumentFreshnessSuspicion {
  const [newest] = open;
  const reasons = new Map(
    open
      .flatMap(({ document }) => document.reasons)
      .map((reason) => [
        canonicalJson([reason.reason, reason.target, reason.line, reason.via]),
        reason,
      ]),
  );
  return {
    ...newest,
    baseRevision: open.findLast((item) => item.baseRevision !== null)?.baseRevision ?? null,
    document: { ...newest.document, reasons: [...reasons.values()] },
  };
}

/** Where the changes of a question are read, and how Git is asked for them. */
interface ChangeReader {
  root: string;
  head: string;
  ask: AskGit;
}

/**
 * The bytes of change under each path `suspicion` names, up to HEAD as the evidence reads them, or
 * null when they are more than one read takes. Without a base a question carries no change.
 */
async function changeBytes(
  { root, head, ask }: ChangeReader,
  suspicion: QueuedDocumentFreshnessSuspicion,
): Promise<((path: string) => number) | null> {
  const paths = suspicionChangedPaths(suspicion);
  const { baseRevision } = suspicion;
  if (baseRevision === null || paths.length === 0) return () => 0;
  const files = await ask({ asks: ["change_bytes", baseRevision, paths], paths }, () =>
    changedFileBytes(root, [baseRevision, head, "--", ...paths]),
  );
  if (files === null) return null;
  return (path) =>
    files
      .filter((file) => file.path === path || file.path.startsWith(`${path.replace(/\/$/u, "")}/`))
      .reduce((sum, { bytes }) => sum + bytes, 0);
}

/** The bytes of each file's diff in `range`, or null when they are more than one read takes. */
async function changedFileBytes(
  root: string,
  range: readonly string[],
): Promise<{ path: string; bytes: number }[] | null> {
  const format = ["--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/"];
  const git = ["--literal-pathspecs", "-c", "core.quotePath=false", "diff"];
  let output: string;
  try {
    output = await residentGit(root, [...git, ...format, "--dst-prefix=b/", ...range]);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return null;
    throw error;
  }
  return output
    .split(/^diff --git /mu)
    .slice(1)
    .map((text) => {
      // "a/<path> b/<path>": both sides name one path, because no rename is looked for.
      const names = text.slice(0, text.indexOf("\n"));
      return { path: names.slice(2, (names.length - 1) / 2), bytes: Buffer.byteLength(text) };
    });
}

/** Every change `suspicion` asks about, or null when it is more than one read takes. */
async function changeSize(reader: ChangeReader, suspicion: QueuedDocumentFreshnessSuspicion) {
  const bytes = await changeBytes(reader, suspicion);
  return bytes === null
    ? null
    : suspicionChangedPaths(suspicion).reduce((sum, path) => sum + bytes(path), 0);
}

/** Takes from `open`, newest first, what fits one question together, or null when nothing does. */
async function fitting(
  reader: ChangeReader,
  open: readonly [QueuedDocumentFreshnessSuspicion, ...QueuedDocumentFreshnessSuspicion[]],
): Promise<QueuedDocumentFreshnessSuspicion | null> {
  const all = joined(open);
  const bytes = await changeBytes(reader, all);
  if (bytes === null) return null;
  let taken: QueuedDocumentFreshnessSuspicion | null = null;
  for (const item of open) {
    const next: QueuedDocumentFreshnessSuspicion = joined(taken === null ? [item] : [taken, item]);
    const size = suspicionChangedPaths(next).reduce((sum, path) => sum + bytes(path), 0);
    if (
      next.document.reasons.length <= MAXIMUM_SUSPICION_REASONS &&
      size <= MAXIMUM_JOINED_CHANGE_BYTES
    )
      taken = next;
  }
  if (taken === null || taken.baseRevision === all.baseRevision) return taken;
  // The sizes were read from the oldest base of all; from a later one a change can be larger.
  const size = await changeSize(reader, taken);
  return size !== null && size <= MAXIMUM_JOINED_CHANGE_BYTES ? taken : null;
}

/**
 * ADR-1125: the one question over a document's open suspicions, or undefined for none. They are
 * joined whole when they fit. Otherwise each is taken, newest first, while the joined change still
 * fits, and what was left out stays open for the question after this one. When nothing fits since
 * the oldest change, the newer half is tried, so many suspicions cost few diffs; at the end the
 * newest is asked by itself, as every suspicion was before.
 */
export async function joinedSuspicion(input: {
  root: string;
  head: string;
  open: readonly QueuedDocumentFreshnessSuspicion[];
  revisions: Pick<RaisedRevisions, "commits">;
  ask: AskGit;
}): Promise<QueuedDocumentFreshnessSuspicion | undefined> {
  const { open } = input;
  if (open.length < 2) return open[0];
  // A base that is gone gives no change to read, so the others' bases say where the question starts.
  const [newest, ...older] = open.map((item) =>
    item.baseRevision === null || input.revisions.commits.has(item.baseRevision)
      ? item
      : { ...item, baseRevision: null },
  );
  for (let count = older.length; count > 0; count = Math.floor(count / 2)) {
    const taken = await fitting(input, [newest!, ...older.slice(0, count)]);
    if (taken !== null) return taken;
  }
  return open[0];
}

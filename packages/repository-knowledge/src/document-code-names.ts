/**
 * ADR-1066: finds the living documents that state a code name the sources held when the line was
 * written and hold no more, or a path that was there then and is gone (ADR-1094). It judges what a
 * commit holds, not what a change touched, so a name whose removal no check saw is still found.
 */

import { visitGitBlobs } from "./document-code-name-blobs.js";
import { codeNameVerdicts, historyCut } from "./document-code-name-history.js";
import { codeNameSources, trackedBlobs } from "./document-code-name-sources.js";
import {
  readCodeNameState,
  writeCodeNameState,
  type JudgedDocument,
} from "./document-code-name-state.js";
import { gonePaths } from "./document-gone-paths.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import type { DocumentFreshnessRemovedName } from "./document-freshness-contract.js";
import { freshnessEvidenceFileAllowed } from "./document-freshness-evidence-path.js";
import { documentCodeNameMentions, isRepositoryPathName } from "./document-named-identifiers.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/** Raise when a rule about names, sources, or verdicts changes, so kept answers are read again. */
const CODE_NAME_RULES_VERSION = 2;
/** How long one observation dates lines; the documents left over wait for the next one. */
const DATING_MILLISECONDS = 20_000;
/** The check could not finish; the detail says what stopped it. */
const CODE_NAMES_UNREADABLE = "freshness_code_names_unreadable";
const MAXIMUM_DETAIL_CHARACTERS = 200;
/** One finding's names; the rest are asked about once these are answered or gone. */
const MAXIMUM_NAMES_PER_FINDING = 16;

/** What the check could not say, so that a missing finding is not read as a clean document. */
export type DocumentCodeNameHealth =
  | {
      status: "read";
      /** Documents whose names no source holds and whose lines are not dated yet. */
      waitingDocuments: number;
      /** Names no source holds whose line has no writing commit Git can tell. */
      undatedNames: number;
    }
  | { status: "unavailable"; reasonCode: typeof CODE_NAMES_UNREADABLE; detail: string };

export interface DocumentCodeNameObservation {
  /** The names of each document, at the lines of the commit. */
  removed: Map<string, DocumentFreshnessRemovedName[]>;
  health: DocumentCodeNameHealth;
}

interface DocumentCodeNameInput {
  root: string;
  commit: string;
  assembledCommit: string | null;
  policy: Pick<RepositoryKnowledgePolicy, "exclude">;
  /** ADR-0716: a record states its date and never names a current thing. */
  recordRoots: readonly string[];
  datingMilliseconds?: number;
}

/** Reads the names each changed document states; an unchanged one keeps its mentions and verdicts. */
async function statedNames(
  root: string,
  documents: readonly [path: string, blob: string][],
  kept: ReadonlyMap<string, JudgedDocument>,
): Promise<Map<string, JudgedDocument>> {
  const stated = new Map<string, JudgedDocument>();
  const unread: [path: string, blob: string][] = [];
  for (const [path, blob] of documents) {
    const earlier = kept.get(path);
    if (earlier?.blob === blob) stated.set(path, earlier);
    else unread.push([path, blob]);
  }
  await visitGitBlobs(
    root,
    unread.map(([, blob]) => blob),
    (index, bytes) => {
      const [path, blob] = unread[index]!;
      const mentions = documentCodeNameMentions(bytes.toString("utf8"));
      stated.set(path, { blob, mentions, verdicts: new Map(), undatedFrom: null });
      return true;
    },
  );
  return stated;
}

/** The documents' blobs in the repository's own commit under an assembled one, or null without. */
async function ownDocuments(
  root: string,
  assembledCommit: string | null,
  excluded: (path: string) => boolean,
): Promise<ReadonlyMap<string, string> | null> {
  if (assembledCommit === null) return null;
  return (await trackedBlobs(root, `${assembledCommit}^`, excluded)).documents;
}

async function judgeDocuments(input: DocumentCodeNameInput): Promise<DocumentCodeNameObservation> {
  const { root, commit, recordRoots } = input;
  const excluded = compileKnowledgeScannerExclusion(input.policy);
  const rules = sha256(
    canonicalJson({ version: CODE_NAME_RULES_VERSION, exclude: input.policy.exclude, recordRoots }),
  );
  const kept = await readCodeNameState(root, rules);
  const tracked = await trackedBlobs(root, commit, excluded);
  const documents = await statedNames(
    root,
    [...tracked.documents].filter(([path]) => !documentFreshnessRecord(path, recordRoots)),
    kept?.documents ?? new Map(),
  );
  const names = new Set(
    [...documents.values()].flatMap(({ mentions }) => mentions.map(({ name }) => name)),
  );
  const sources = await codeNameSources({
    ...{ root, commit, sources: tracked.sources, kept: kept?.sources ?? null },
    names: [...names].filter((name) => !isRepositoryPathName(name)),
  });
  const pathsGone = await gonePaths(root, tracked, [...names].filter(isRepositoryPathName));
  const isGone = (name: string) =>
    isRepositoryPathName(name) ? pathsGone.has(name) : sources.absent.has(name);
  const isEvidence = (path: string) => !excluded(path) && freshnessEvidenceFileAllowed(path);
  const removed = new Map<string, DocumentFreshnessRemovedName[]>();
  const health = { status: "read" as const, waitingDocuments: 0, undatedNames: 0 };
  const own = await ownDocuments(root, input.assembledCommit, excluded);
  const cut = await historyCut(root);
  const until = Date.now() + (input.datingMilliseconds ?? DATING_MILLISECONDS);
  for (const [path, document] of documents) {
    // Only another cut, or other bytes under Lervo's commit, can date a line of the same blob.
    const readFrom = canonicalJson({ cut, own: own?.get(path) ?? null });
    if (document.undatedFrom !== readFrom) {
      for (const [name, { verdict }] of document.verdicts)
        if (verdict === "undated") document.verdicts.delete(name);
      document.undatedFrom = readFrom;
    }
    const unwritten = own !== null && !own.has(path);
    const gone = document.mentions.filter(({ name }) => isGone(name));
    const undecided = gone.filter(({ name }) => !document.verdicts.has(name));
    if (undecided.length > 0 && !unwritten) {
      if (Date.now() >= until) health.waitingDocuments += 1;
      else
        for (const [name, verdict] of await codeNameVerdicts({
          ...{ root, commit, path, shallow: cut !== null },
          assembledCommit: input.assembledCommit,
          mentions: undecided,
          isSource: (source) => !source.endsWith(".md") && isEvidence(source),
          isEvidence,
        }))
          document.verdicts.set(name, verdict);
    }
    const stated: DocumentFreshnessRemovedName[] = [];
    for (const { name } of gone) {
      const verdict = document.verdicts.get(name);
      if (verdict?.verdict === "removed")
        stated.push({
          ...{ name, line: verdict.line, heldIn: verdict.heldIn, writtenIn: verdict.writtenIn },
        });
      else if (verdict?.verdict === "undated" || (verdict === undefined && unwritten))
        health.undatedNames += 1;
    }
    if (stated.length > 0) removed.set(path, stated);
  }
  // A fetch moved the cut while lines were dated, so no undated verdict says what it was read from.
  if ((await historyCut(root)) !== cut)
    for (const document of documents.values()) document.undatedFrom = null;
  await writeCodeNameState(root, rules, { sources, documents });
  return { removed, health };
}

/**
 * The removed names each living document of `commit` states. The other findings stand without this
 * check, so its failure is reported as health and never as a document without removed names.
 */
export async function observeRemovedCodeNames(
  input: DocumentCodeNameInput,
): Promise<DocumentCodeNameObservation> {
  try {
    return await judgeDocuments(input);
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split("\n")[0]!;
    return {
      removed: new Map(),
      health: {
        status: "unavailable",
        reasonCode: CODE_NAMES_UNREADABLE,
        detail: detail.slice(0, MAXIMUM_DETAIL_CHARACTERS),
      },
    };
  }
}

/**
 * Those of `removed` that a document's present bytes still state and no assessment answered, each
 * at the present line nearest to the one the commit held it on.
 */
export function statedRemovedNames(
  content: string,
  removed: readonly DocumentFreshnessRemovedName[],
  answered: readonly string[],
): DocumentFreshnessRemovedName[] {
  if (removed.length === 0) return [];
  const mentions = new Map(documentCodeNameMentions(content).map((m) => [m.name, m.lines]));
  return removed
    .flatMap((item) => {
      const lines = mentions.get(item.name);
      if (lines === undefined || answered.includes(item.name)) return [];
      const line = lines.reduce((nearest, at) =>
        Math.abs(at - item.line) < Math.abs(nearest - item.line) ? at : nearest,
      );
      return [{ ...item, line }];
    })
    .slice(0, MAXIMUM_NAMES_PER_FINDING);
}

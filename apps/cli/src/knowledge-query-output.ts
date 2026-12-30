// The text lines `lervo knowledge query` prints for its hits, and their reading back. The ADE
// shows what an agent's search found from these lines (ADE session-host protocol, "Tool detail"),
// so the format and its reader live together and a test holds them to each other.
import {
  evidencePassageLines,
  type EvidenceOmission,
  type InteractiveKnowledgeEvidence,
  type QualityPassage,
} from "@lervo/repository-context";
import type {
  GoverningExclusion,
  KnowledgeFreshness,
  KnowledgeQueryHit,
  KnowledgeQueryResult,
  UnsearchedDocuments,
  UnstoredPreparationCache,
} from "@lervo/repository-knowledge";

import { namedFileLine, type LeftOutGroup, type TargetNaming } from "./governing-preference.js";
import type { CliIo } from "./types.js";

const HEADLINE =
  /^Repository knowledge recommendations \((\d+); not evidence of loaded, injected, or used\)$/u;
const HIT = /^ {2}\s*\d+ {2}(.+) · (.+) · (current|stale|unknown)$/u;

/** The first line of the text output: how many documents the query recommended. */
export function knowledgeQueryHeadline(count: number): string {
  return `Repository knowledge recommendations (${count}; not evidence of loaded, injected, or used)`;
}

/** Longer than the headings documents have, so only one no reader needs whole is cut. */
const TITLE_CHARACTERS_SHOWN = 200;

/** One hit's line: its score, title, path, and freshness. A longer title is cut, and shows it. */
export function knowledgeQueryHitLine(
  hit: Pick<KnowledgeQueryHit, "score" | "title" | "path" | "freshness">,
): string {
  const title = [...hit.title];
  const shown =
    title.length > TITLE_CHARACTERS_SHOWN
      ? `${title.slice(0, TITLE_CHARACTERS_SHOWN).join("")}…`
      : hit.title;
  return `  ${hit.score.toString().padStart(2)}  ${shown} · ${hit.path} · ${hit.freshness}`;
}

const MAXIMUM_NAMED_FILES_SHOWN = 8;

/** How a line ends that shows only the first of its names: `more` is how many it left out. */
const andMoreText = (more: number): string => (more > 0 ? `, and ${more} more` : "");

/** Every line the answer prints of what names its target files (ADR-1022). */
const TARGET_NAMING_TEXT = {
  heading:
    "What current documents say of each target file. Open them at the line before you edit the file:",
  leftOutHeading: "Documents that name a target file but do not govern it, with the reason:",
  more: (count: number) => `- and ${targetFiles(count)} more; ask for them in another query.`,
  unnamed: (count: number) =>
    `No governing document names ${targetFiles(count)} of this query itself.`,
  unknown: (count: number) =>
    `${GOVERNING_INDEX_MISSING}: Lervo could not tell which documents name ${targetFiles(count)}, because no governing index is stored.`,
} as const;

/** Why a document that names a file does not govern it, in the words the answer prints. */
const EXCLUSION_TEXT: Record<GoverningExclusion, string> = {
  historical: "no longer current",
  roadmap: "roadmap",
  record: "record of its date",
  skill: "skill",
  path_full: "over the limit of documents for one file",
};

/** The fixed code of an answer that could not read which documents name its target files. */
const GOVERNING_INDEX_MISSING = "governing_index_missing";

const targetFiles = (count: number) => `${count} target ${count === 1 ? "file" : "files"}`;

/** What names a target file and does not govern it, with why, so nothing is left out unsaid. */
function leftOutLines(leftOut: Extract<TargetNaming, { status: "read" }>["leftOut"]): string[] {
  if (leftOut.length === 0) return [];
  const more = leftOut.length - MAXIMUM_NAMED_FILES_SHOWN;
  return [
    TARGET_NAMING_TEXT.leftOutHeading,
    ...leftOut
      .slice(0, MAXIMUM_NAMED_FILES_SHOWN)
      .map(({ path, groups }) => `- ${path}: ${groups.map(leftOutGroupText).join("; ")}`),
    ...(more > 0 ? [TARGET_NAMING_TEXT.more(more)] : []),
  ];
}

function leftOutGroupText({ reason, count, documents }: LeftOutGroup): string {
  const more = count - documents.length;
  return `${documents.join(", ")}${andMoreText(more)} (${EXCLUSION_TEXT[reason]})`;
}

/**
 * The documents that name each target file, before the hits: a reader often keeps only
 * the first lines, and these are the documents to open before the edit (ADR-1022).
 */
export function targetNamingLines(naming: TargetNaming): string[] {
  if (naming.status === "unknown") return [TARGET_NAMING_TEXT.unknown(naming.files.length)];
  const { named, unnamed, leftOut } = naming;
  const more = named.length - MAXIMUM_NAMED_FILES_SHOWN;
  return [
    ...(named.length === 0
      ? []
      : [
          TARGET_NAMING_TEXT.heading,
          ...named.slice(0, MAXIMUM_NAMED_FILES_SHOWN).map((file) => namedFileLine(file, "whole")),
          ...(more > 0 ? [TARGET_NAMING_TEXT.more(more)] : []),
        ]),
    ...(unnamed.length === 0 ? [] : [TARGET_NAMING_TEXT.unnamed(unnamed.length)]),
    ...leftOutLines(leftOut),
  ];
}

const UNAFFECTED = "repository files and owner rules are unaffected";

/**
 * What the recommendations could not cover: an unbuilt knowledge output, and (ADR-0649) one line
 * for each evidence source the query left out. None when the knowledge is built and all verified.
 */
export function knowledgeQueryCoverageNotes(
  knowledgeBuild: "built" | "not_built",
  evidence: InteractiveKnowledgeEvidence,
): string[] {
  const notes: string[] = [];
  if (knowledgeBuild === "not_built")
    notes.push(
      "Repository knowledge is not built in this checkout, so a query searches only its documents, without generated pages or reviewed claims. Run `lervo migrate knowledge`; Git ignores the generated output.",
    );
  const verification = evidence.verificationResults;
  if (verification.status === "partial")
    notes.push(
      `Evidence degraded: ${verification.omittedCount} recorded verification ${verification.omittedCount === 1 ? "result" : "results"} could not be verified against ${verification.omittedCount === 1 ? "its" : "their"} suite or stored original and ${verification.omittedCount === 1 ? "was" : "were"} left out of the search; ${UNAFFECTED}.`,
    );
  if (verification.status === "omitted")
    notes.push(
      `Evidence degraded: the recorded verification history could not be verified, so verification results were left out of the search; ${UNAFFECTED}.`,
    );
  if (evidence.executionEvents.status === "omitted")
    notes.push(
      `Evidence degraded: the recorded execution events could not be verified, so they were left out of the search; ${UNAFFECTED}.`,
    );
  return notes;
}

/** One line per reason documents were left out: its fixed code first, then how many and which. */
function unsearchedDocumentsLine({ reason, count, paths }: UnsearchedDocuments): string {
  const more = count - paths.length;
  return `${reason}: Lervo could not search ${count} current ${count === 1 ? "document" : "documents"}: ${paths.join(", ")}${andMoreText(more)}.`;
}

/** Why a projection could not be stored, in the words the answer prints. */
const UNSTORED_CACHE_TEXT = {
  oversize: (bytes: number, maximumBytes: number) =>
    `it is ${bytes} bytes, over the ${maximumBytes}-byte bound`,
  directoryUnsafe: "its directory under .lervo/state is missing, not a directory, or a link",
  historyMoved: "the repository's Git directory changed while the history was read",
  writeFailed: (reason: string) => `the write failed with ${reason}`,
} as const;

export function unstoredCacheCause(unstored: UnstoredPreparationCache): string {
  switch (unstored.code) {
    case "preparation_cache_oversize":
      return UNSTORED_CACHE_TEXT.oversize(unstored.bytes, unstored.maximumBytes);
    case "preparation_cache_directory_unsafe":
      return UNSTORED_CACHE_TEXT.directoryUnsafe;
    case "preparation_cache_history_moved":
      return UNSTORED_CACHE_TEXT.historyMoved;
    case "preparation_cache_write_failed":
      return UNSTORED_CACHE_TEXT.writeFailed(unstored.reason);
  }
}

/** One line per projection the preparation could not store, its fixed code first. */
export function unstoredPreparationCacheLine(
  unstored: UnstoredPreparationCache,
  command: "query" | "lint" | "status" | "declaration" | "refresh",
): string {
  return `${unstored.code}: Lervo could not store the ${unstored.cache} preparation cache: ${unstoredCacheCause(unstored)}. The next ${command} prepares it again.`;
}

/** Tells a command's error output, one line each, what the command could not store. */
export function unstoredPreparationCacheReport(
  io: Pick<CliIo, "stderr">,
  command: Parameters<typeof unstoredPreparationCacheLine>[1],
): (unstored: readonly UnstoredPreparationCache[]) => void {
  return (unstored) => {
    for (const cache of unstored) io.stderr(`${unstoredPreparationCacheLine(cache, command)}\n`);
  };
}

const OMITTED_PATHS_SHOWN = 5;
const OMISSION_CAUSES: Record<EvidenceOmission["reason"], string> = {
  evidence_over_budget:
    "the best passage of each, with its headings, exceeds the bytes left for exact text",
  evidence_source_too_large: "the file is over the bound for a document read whole",
  evidence_observation_bound: "the preparation already holds as many sources or sections as it can",
  evidence_instruction_source: "the document is an instruction source of this query",
  evidence_rank_limit: "no passage of theirs is among the best for this query",
  evidence_not_ranked: "one search cannot hold their passages with those of the others",
  evidence_not_prepared: "context preparation did not finish; the Context quality line says why",
};

/** One line per reason recommended documents have no exact text: its code, how many, and which. */
function omittedEvidenceLines(omissions: readonly EvidenceOmission[]): string[] {
  return [...new Set(omissions.map(({ reason }) => reason))].map((reason) => {
    const omitted = omissions.filter((omission) => omission.reason === reason);
    const shown = omitted
      .slice(0, OMITTED_PATHS_SHOWN)
      .map((omission) =>
        "bytes" in omission
          ? `${omission.path} (${omission.bytes} bytes, limit ${omission.maximumBytes})`
          : omission.path,
      );
    const more = omitted.length - shown.length;
    return `${reason}: exact text is not shown for ${omitted.length} recommended ${omitted.length === 1 ? "document" : "documents"}, because ${OMISSION_CAUSES[reason]}: ${shown.join(", ")}${andMoreText(more)}.`;
  });
}

const OMITTED_WORDS_SHOWN = 10;

/** The words of the request the bounded search did not take: its code, how many, and which. */
function omittedWordsLines(words: readonly string[]): string[] {
  if (words.length === 0) return [];
  const more = words.length - OMITTED_WORDS_SHOWN;
  return [
    `query_over_search_bound: ${words.length} ${words.length === 1 ? "word" : "words"} of this query ${words.length === 1 ? "was" : "were"} not searched, because one search is bounded: ${words.slice(0, OMITTED_WORDS_SHOWN).join(" ")}${andMoreText(more)}. A current document that one file name in the query identifies is still listed first; ask about the rest in a shorter query.`,
  ];
}

/**
 * The passages, each under its document and headings. They are parts of longer documents, so the
 * first line says what they leave out and what to do before relying on one.
 */
function passageLines(passages: readonly QualityPassage[], documents: number): string[] {
  if (passages.length === 0) return [];
  const shown = new Set(passages.map(({ path }) => path)).size;
  return [
    `The passages that match the query best, from ${shown} of ${documents} recommended ${documents === 1 ? "document" : "documents"}. The rest of each document is not shown, and a condition, an exception, or a later decision may stand there: open the document before you answer, decide, or write by it.`,
    ...passages.flatMap(evidencePassageLines),
  ];
}

/**
 * The lines a query that prepared its recommendations starts with. The documents and their best
 * passages come first, since a reader often takes only the first lines; what the search did not
 * cover follows them.
 */
export function knowledgeQueryResultLines(
  result: KnowledgeQueryResult,
  knowledgeBuild: "built" | "not_built",
  evidence: InteractiveKnowledgeEvidence,
  passages: readonly QualityPassage[],
  omittedPassages: readonly EvidenceOmission[],
  omittedWords: readonly string[],
  naming: TargetNaming,
): string[] {
  return [
    knowledgeQueryHeadline(result.hits.length),
    ...knowledgeQueryCoverageNotes(knowledgeBuild, evidence),
    ...targetNamingLines(naming),
    ...result.hits.map(knowledgeQueryHitLine),
    ...passageLines(passages, result.hits.length),
    `Scan coverage: ${result.coverage}; skipped for budget: ${result.skippedForBudget.count} sources, ${result.skippedForBudget.bytes} bytes${result.skippedForBudget.classes.length ? `; classes: ${result.skippedForBudget.classes.join(", ")}` : ""}.`,
    ...(result.retention.observedOnly.count === 0
      ? []
      : [
          `Find gap (repository scanner): ${result.retention.observedOnly.count} observed-only sources, ${result.retention.observedOnly.bytes} bytes (${result.retention.observedOnly.classes.join(", ")}) are hashed and change-tracked but not searched by symbol or section.`,
        ]),
    ...omittedWordsLines(omittedWords),
    ...result.unsearchedDocuments.map(unsearchedDocumentsLine),
    ...result.unstoredPreparationCaches.map((cache) =>
      unstoredPreparationCacheLine(cache, "query"),
    ),
    ...omittedEvidenceLines(omittedPassages),
  ];
}

export interface PrintedKnowledgeQueryHit {
  readonly title: string;
  readonly path: string;
  readonly freshness: KnowledgeFreshness;
}

/**
 * What a text output says the query found: the count from its headline, and its hits in rank
 * order, or undefined when the output does not start with the headline.
 */
export function readKnowledgeQueryOutput(
  output: string,
): { found: number; hits: PrintedKnowledgeQueryHit[] } | undefined {
  const lines = output.split("\n");
  const headline = HEADLINE.exec(lines[0]?.trimEnd() ?? "");
  if (headline === null) return undefined;
  const hits: PrintedKnowledgeQueryHit[] = [];
  for (const line of lines.slice(1)) {
    const hit = HIT.exec(line.trimEnd());
    if (hit !== null)
      hits.push({
        title: hit[1] as string,
        path: hit[2] as string,
        freshness: hit[3] as KnowledgeFreshness,
      });
  }
  return { found: Number(headline[1]), hits };
}

/**
 * The first line when retrieval was not prepared. It carries no count, so neither an agent nor the
 * ADE's reader above takes the missing recommendations for zero.
 */
export function knowledgeQueryUnpreparedLine(retrieval: {
  reasonCode: string;
  reason: string;
}): string {
  return `Lervo could not prepare repository knowledge recommendations (${retrieval.reasonCode}): ${retrieval.reason} The applied owner instructions below do not depend on them.`;
}

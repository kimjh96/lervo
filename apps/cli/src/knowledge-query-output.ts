// The text lines `lervo knowledge query` prints for its hits, and their reading back. The ADE
// shows what an agent's search found from these lines (ADE session-host protocol, "Tool detail"),
// so the format and its reader live together and a test holds them to each other.
import type { EvidenceOmission, InteractiveKnowledgeEvidence } from "@lervo/repository-context";
import type {
  KnowledgeFreshness,
  KnowledgeQueryHit,
  KnowledgeQueryResult,
  UnsearchedDocuments,
  UnstoredPreparationCache,
} from "@lervo/repository-knowledge";

const HEADLINE =
  /^Repository knowledge recommendations \((\d+); not evidence of loaded, injected, or used\)$/u;
const HIT = /^ {2}\s*\d+ {2}(.+) · (.+) · (current|stale|unknown)$/u;

/** The first line of the text output: how many documents the query recommended. */
export function knowledgeQueryHeadline(count: number): string {
  return `Repository knowledge recommendations (${count}; not evidence of loaded, injected, or used)`;
}

/** One hit's line: its score, title, path, and freshness. */
export function knowledgeQueryHitLine(
  hit: Pick<KnowledgeQueryHit, "score" | "title" | "path" | "freshness">,
): string {
  return `  ${hit.score.toString().padStart(2)}  ${hit.title} · ${hit.path} · ${hit.freshness}`;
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
  return `${reason}: Lervo could not search ${count} current ${count === 1 ? "document" : "documents"}: ${paths.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
}

/** One line per projection the preparation could not store, its fixed code first. */
function unstoredPreparationCacheLine(unstored: UnstoredPreparationCache): string {
  const cause =
    unstored.code === "preparation_cache_oversize"
      ? `it is ${unstored.bytes} bytes, over the ${unstored.maximumBytes}-byte bound`
      : unstored.code === "preparation_cache_directory_unsafe"
        ? "its directory under .lervo/state is missing, not a directory, or a link"
        : `the write failed with ${unstored.reason}`;
  return `${unstored.code}: Lervo could not store the ${unstored.cache} preparation cache: ${cause}. The next query prepares it again.`;
}

const OMITTED_PATHS_SHOWN = 5;
const OMISSION_CAUSES: Record<EvidenceOmission["reason"], string> = {
  evidence_over_budget: "the sections that must stay together exceed the bytes left for exact text",
  evidence_section_bound: "the sections that must stay together are too many for one document",
  evidence_no_matching_section: "the whole text does not fit and no section shares a query term",
  evidence_source_too_large: "the file is over the bound for a document read whole",
  evidence_observation_bound: "the preparation already holds as many sources or sections as it can",
  evidence_instruction_source: "the document is an instruction source of this query",
  evidence_rank_limit: "only the first recommended documents are read for exact text",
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
    return `${reason}: exact text is not shown for ${omitted.length} recommended ${omitted.length === 1 ? "document" : "documents"}, because ${OMISSION_CAUSES[reason]}: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
  });
}

const OMITTED_WORDS_SHOWN = 10;

/** The words of the request the bounded search did not take: its code, how many, and which. */
function omittedWordsLines(words: readonly string[]): string[] {
  if (words.length === 0) return [];
  const more = words.length - OMITTED_WORDS_SHOWN;
  return [
    `query_over_search_bound: ${words.length} ${words.length === 1 ? "word" : "words"} of this query ${words.length === 1 ? "was" : "were"} not searched, because one search is bounded: ${words.slice(0, OMITTED_WORDS_SHOWN).join(" ")}${more > 0 ? `, and ${more} more` : ""}. A current document that one file name in the query identifies is still listed first; ask about the rest in a shorter query.`,
  ];
}

/** The lines a query that prepared its recommendations starts with: count, coverage, and hits. */
export function knowledgeQueryResultLines(
  result: KnowledgeQueryResult,
  knowledgeBuild: "built" | "not_built",
  evidence: InteractiveKnowledgeEvidence,
  omittedPassages: readonly EvidenceOmission[],
  omittedWords: readonly string[],
): string[] {
  return [
    knowledgeQueryHeadline(result.hits.length),
    ...knowledgeQueryCoverageNotes(knowledgeBuild, evidence),
    `Scan coverage: ${result.coverage}; skipped for budget: ${result.skippedForBudget.count} sources, ${result.skippedForBudget.bytes} bytes${result.skippedForBudget.classes.length ? `; classes: ${result.skippedForBudget.classes.join(", ")}` : ""}.`,
    ...(result.retention.observedOnly.count === 0
      ? []
      : [
          `Find gap (repository scanner): ${result.retention.observedOnly.count} observed-only sources, ${result.retention.observedOnly.bytes} bytes (${result.retention.observedOnly.classes.join(", ")}) are hashed and change-tracked but not searched by symbol or section.`,
        ]),
    ...omittedWordsLines(omittedWords),
    ...result.unsearchedDocuments.map(unsearchedDocumentsLine),
    ...result.unstoredPreparationCaches.map(unstoredPreparationCacheLine),
    ...omittedEvidenceLines(omittedPassages),
    ...result.hits.map(knowledgeQueryHitLine),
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

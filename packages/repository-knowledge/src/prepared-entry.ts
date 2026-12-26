import { documentConceptTitle } from "./document-concepts.js";
import { historicalDocumentMarker, type archiveScopes } from "./historical-documents.js";
import { sha256 } from "./integrity.js";
import type { PreparedKnowledgeEntry } from "./query-evaluation.js";
import type { PublicationText } from "./query-publications.js";
import type { StoredClaim, StoredConcept } from "./store-reader.js";
import type { KnowledgeQueryHit } from "./types.js";

/**
 * What a corpus entry holds beyond its concept and publication text: the judgments that read the
 * linked claims, the decision taxonomy, and the repository scan. A stored corpus keeps them per
 * entry, so that a reused corpus needs no claim, taxonomy, or scan read (ADR-0837).
 */
export interface PreparedEntryJudgment {
  /** A document's own title as its current text gives it; a generated page keeps its concept's. */
  title: string;
  freshness: KnowledgeQueryHit["freshness"];
  assurance: KnowledgeQueryHit["assurance"];
  historical: boolean;
  /** The linked claims' statements, one per line, searched together with the publication. */
  claims: string;
}

/** Judges one publication from its linked claims, its freshness, and the archive scopes. */
export function preparedEntryJudgment(
  publication: PublicationText & { concept: StoredConcept },
  context: {
    linkedClaims: readonly StoredClaim[];
    freshness: KnowledgeQueryHit["freshness"];
    archiveScopes: ReturnType<typeof archiveScopes>;
    titles: { language: string; fallback: string };
  },
): PreparedEntryJudgment {
  const { concept } = publication;
  return {
    ...judgedText(publication, context),
    freshness: context.freshness,
    assurance:
      context.linkedClaims.length > 0 || concept.assurance === "human_reviewed"
        ? "human_reviewed"
        : "unreviewed",
    claims: context.linkedClaims.map((claim) => claim.statement).join("\n"),
  };
}

/** What the publication's own text decides; an edit of it changes nothing else but freshness. */
export function judgedText(
  publication: PublicationText & { concept: StoredConcept },
  context: {
    archiveScopes: ReturnType<typeof archiveScopes>;
    titles: { language: string; fallback: string };
  },
): Pick<PreparedEntryJudgment, "title" | "historical"> {
  const { concept } = publication;
  return {
    title:
      concept.ownership === "user"
        ? documentConceptTitle(
            { path: concept.path, content: publication.content },
            context.titles.language,
            context.titles.fallback,
          )
        : concept.title,
    historical:
      concept.ownership === "user" &&
      historicalDocumentMarker({
        path: concept.path,
        content: publication.content,
        archiveScopes: context.archiveScopes,
      }) !== null,
  };
}

/**
 * How an entry's search text joins its publication and its claims. The publication's content
 * hash determines its content, so this format, that hash, and the claims determine the text.
 */
const SEARCH_TEXT_FORMAT = 1;

/** One publication as the index holds it: its hit, its search text, and its history. */
export function preparedKnowledgeEntry(
  publication: PublicationText & { concept: StoredConcept },
  judgment: PreparedEntryJudgment,
): PreparedKnowledgeEntry {
  const { concept } = publication;
  return {
    hit: {
      conceptId: concept.conceptId,
      title: judgment.title,
      path: concept.path,
      ownership: concept.ownership,
      assurance: judgment.assurance,
      freshness: judgment.freshness,
      contentHash: publication.contentHash,
      byteCount: publication.byteCount,
    },
    searchText: `${publication.content}\n${judgment.claims}`,
    searchKey: sha256(
      JSON.stringify([SEARCH_TEXT_FORMAT, publication.contentHash, judgment.claims]),
    ),
    historical: judgment.historical,
  };
}

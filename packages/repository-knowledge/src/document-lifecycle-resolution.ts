import type { DocumentLifecycleEvidence } from "./document-lifecycle-model.js";
import {
  documentNamedIdentifiers,
  documentRecordsRemoval,
  namesTouchedByChange,
} from "./document-named-identifiers.js";
import {
  pathNode,
  relationNodeParts,
  type RelationDocument,
  type RelationEdge,
} from "./relation-web-model.js";
import type { RelationSuspectEvidence } from "./relation-web-suspects.js";
import { relationNodeDocument, type RelationWeb } from "./relation-web.js";

/** Whether an edge of the document that `counts` accepts leads to another document. */
function documentNames(
  web: RelationWeb,
  document: RelationDocument,
  target: string,
  counts: (edge: RelationEdge) => boolean = () => true,
): boolean {
  return document.edges.some((edge) => {
    if (!counts(edge)) return false;
    const node =
      edge.to === pathNode(document.path) && edge.evidence.sourceDocument === document.path
        ? edge.from
        : edge.to;
    return relationNodeDocument(web, node) === target;
  });
}

/**
 * Whether an edge names a document back: a Markdown link anywhere, or any header line. A number or
 * path the text only mentions leads no reader to the declaring record as a change to this one.
 */
function namesBack(edge: RelationEdge): boolean {
  return edge.kind === "links_to" || edge.evidence.strength === "header";
}

export interface LifecycleResolutionInput {
  web: RelationWeb;
  document: RelationDocument;
  evidence: RelationSuspectEvidence;
  /** The document's current bytes, or null when unreadable. */
  content: string | null;
  /**
   * Added and removed lines of a changed path, or null when they are unavailable (a binary or
   * unreadable diff), which leaves a `path_changed` reason to the provider.
   */
  changedLines: (changedPath: string) => readonly string[] | null;
}

/** The text a removal reason names: a path, a package name, or command words. */
function removedName(evidence: RelationSuspectEvidence): string {
  return relationNodeParts(evidence.target).key;
}

/**
 * ADR-0562 deterministic resolution of one reverse-lookup reason, before any provider spend:
 *
 * - `target_amended`: an amendment adds to its target; it never invalidates a document naming it.
 * - `moved_target`: a reviewed lineage record maps the removed path; reference lint and link
 *   repair own the rewrite, so the lifecycle does not spend a provider call on it.
 * - `target_superseded`: settled when the document already names the superseding document.
 * - `path_changed`: settled when the changed lines contain no identifier the document names.
 * - `path_removed`, `package_removed`, `command_removed`: settled when every line naming the
 *   removed part already records its removal; otherwise the provider decides.
 * - `amended` and `superseded_in_part` are returned as null: missing reverse header lines are
 *   computed from the current web, not from one change (see `missingReverseHeaders`).
 */
export function resolveLifecycleReason(
  input: LifecycleResolutionInput,
): DocumentLifecycleEvidence | null {
  const { evidence } = input;
  switch (evidence.reason) {
    case "amended":
    case "superseded_in_part":
      return null;
    case "target_amended":
    case "moved_target":
      return { ...evidence, resolution: "deterministic" };
    case "target_superseded":
      return {
        ...evidence,
        resolution:
          evidence.via !== undefined && documentNames(input.web, input.document, evidence.via)
            ? "deterministic"
            : "provider",
      };
    case "path_changed": {
      const changed = evidence.via ?? relationNodeParts(evidence.target).key;
      const lines = input.changedLines(changed);
      if (lines === null || input.content === null) return { ...evidence, resolution: "provider" };
      const touched = namesTouchedByChange(documentNamedIdentifiers(input.content), lines);
      return touched.length === 0
        ? { ...evidence, resolution: "deterministic" }
        : { ...evidence, resolution: "provider", matchedNames: touched.slice(0, 16) };
    }
    default:
      return {
        ...evidence,
        resolution:
          input.content !== null && documentRecordsRemoval(input.content, removedName(evidence))
            ? "deterministic"
            : "provider",
      };
  }
}

/**
 * Reverse header lines another current declaration requires of this document: an amendment it
 * does not name back (a header line or any Markdown link), a superseded part it does not name
 * back, or a full supersession its own `Status:` line does not declare. Each is a mechanical edit.
 *
 * ADR-0716: a proposal declares nothing until its `Status:` becomes `accepted`, so a `proposed`
 * document requires no line back yet; naming it as `Amended by` would record a change not in force.
 * An amendment by a historical document is no longer in force either (ADR-0551), while what a
 * historical document superseded stays superseded.
 */
export function missingReverseHeaders(
  web: RelationWeb,
  document: RelationDocument,
): DocumentLifecycleEvidence[] {
  if (document.historical) return [];
  const missing = new Map<string, DocumentLifecycleEvidence>();
  for (const edge of web.inbound.get(pathNode(document.path)) ?? []) {
    if (edge.kind !== "amends" && edge.kind !== "supersedes" && edge.kind !== "supersedes_part")
      continue;
    const declaring = edge.evidence.sourceDocument;
    if (declaring === document.path) continue;
    const declarer = web.documents.get(declaring);
    if (declarer?.status === "proposed") continue;
    if (edge.kind === "amends" && declarer?.historical === true) continue;
    if (relationNodeDocument(web, edge.to) !== document.path) continue;
    const by = relationNodeDocument(web, edge.from);
    if (by === null || by === document.path) continue;
    const reason =
      edge.kind === "amends"
        ? "amended"
        : edge.kind === "supersedes_part"
          ? "superseded_in_part"
          : "superseded_undeclared";
    if (reason !== "superseded_undeclared" && documentNames(web, document, by, namesBack)) continue;
    const key = `${reason}\u0000${by}`;
    if (!missing.has(key))
      missing.set(key, {
        reason,
        target: pathNode(by),
        edgeKind: edge.kind,
        line: 0,
        strength: "header",
        via: declaring,
        ...(edge.part === undefined ? {} : { part: edge.part }),
        resolution: "mechanical",
      });
  }
  return [...missing.values()];
}

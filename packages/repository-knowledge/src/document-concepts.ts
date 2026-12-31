import { basename, extname } from "node:path";

import { stableId } from "./integrity.js";
import type { RepositorySource } from "./types.js";

/**
 * Which repository documents are knowledge concepts, and the identity and title of each. The
 * compiler registers concepts by it, and a query derives the same concept for a document that no
 * concept file registers yet (ADR-0906), so both name one document alike.
 */

/** Whether a source is a document that knowledge publishes and a query searches. */
export function isConceptDocument(
  source: Pick<RepositorySource, "path" | "kind" | "agentArtifact">,
): boolean {
  if (!source.path.endsWith(".md") && !source.path.endsWith(".mdx")) return false;
  if (source.kind === "documentation" || source.kind === "instruction") return true;
  return (
    source.agentArtifact?.role === "skill" ||
    source.agentArtifact?.role === "legacy_command" ||
    source.agentArtifact?.role === "agent_definition"
  );
}

/** The concept a document is known by, whether or not a concept file registers it. */
export function documentConceptId(projectId: string, sourceId: string): string {
  return stableId("concept", { projectId, sourceId });
}

/** The first top heading of a document's text, or null when it has none. */
export function documentFirstHeading(content: string): string | null {
  return content.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() ?? null;
}

/** A document's title: its first heading in the publication language, or its name. */
export function documentConceptTitle(
  document: { path: string; firstHeading: string | null },
  language: string,
  fallbackTitle: string,
): string {
  const { firstHeading } = document;
  if (firstHeading !== null && !(language === "en" && /[\u3131-\uD79D]/u.test(firstHeading)))
    return firstHeading;
  const segments = document.path.split("/");
  const fallback =
    basename(document.path).toLocaleLowerCase() === "skill.md"
      ? (segments.at(-2) ?? "skill")
      : basename(document.path, extname(document.path));
  const normalized = fallback.replaceAll(/[-_]/g, " ");
  return language === "en" && /[\u3131-\u318E\uAC00-\uD7A3]/u.test(normalized)
    ? fallbackTitle
    : normalized;
}

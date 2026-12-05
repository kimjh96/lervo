/**
 * ADR-0716 document kinds. Only a living document can become suspect, reach an agent, or reach a
 * provider; the other kinds say why a document is outside freshness:
 *
 * - `record`: under a `documentFreshness.recordRoots` root. It states what was decided or observed
 *   on its date, so a later change makes it older, not wrong.
 * - `historical`: the ADR-0464 classifier (archive scope, front matter, banner, or a superseded
 *   `Status:` line).
 * - `tool_generated`: a repository tool owns its bytes (ADR-0473).
 * - `living`: every other tracked Markdown document, including skills.
 *
 * A summary is a living document with a derived property, not a kind; see
 * `document-freshness-summary-set.ts`.
 */
export type DocumentFreshnessKind = "record" | "historical" | "tool_generated" | "living";

/** True when the path is one of the record roots or lies below one. */
export function documentFreshnessRecord(path: string, recordRoots: readonly string[]): boolean {
  return recordRoots.some((root) => path === root || path.startsWith(`${root}/`));
}

export function documentFreshnessKind(input: {
  path: string;
  recordRoots: readonly string[];
  historical: boolean;
  toolGenerated: boolean;
}): DocumentFreshnessKind {
  if (documentFreshnessRecord(input.path, input.recordRoots)) return "record";
  if (input.historical) return "historical";
  if (input.toolGenerated) return "tool_generated";
  return "living";
}

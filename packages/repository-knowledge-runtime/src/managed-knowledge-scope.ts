/**
 * Generated knowledge outputs: every file under these roots is rebuilt from its sources, so losing
 * one loses nothing (ADR-0933).
 */
const rebuildableKnowledgeRoots = [".lervo/state/knowledge/current", "docs/knowledge"] as const;

/**
 * Lervo-managed knowledge state a convergence writer may change in addition to the delegated roots.
 * ADR-0485 adds the document layout and the move/split lineage records that every repository layout
 * plan writes as `lervo_generated` operations; without them a layout plan could neither be approved
 * nor applied. Authority inputs under `.lervo/knowledge/`, such as the delegation and the asset
 * disposition manifest, stay outside this scope.
 */
export const convergenceManagedKnowledgeRoots = [
  ...rebuildableKnowledgeRoots,
  ".lervo/state/knowledge/canonicalization-candidates",
  ".lervo/knowledge/document-normalizations",
  ".lervo/knowledge/instruction-bridges",
  ".lervo/knowledge/document-layout.yaml",
  ".lervo/knowledge/source-lineage",
] as const;

function under(roots: readonly string[], path: string): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}/`));
}

export function convergenceManagedKnowledgePath(path: string): boolean {
  return under(convergenceManagedKnowledgeRoots, path);
}

export function rebuildableKnowledgePath(path: string): boolean {
  return under(rebuildableKnowledgeRoots, path);
}

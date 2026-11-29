import type { Workspace } from "./types";

/** A conversation's place in the sidebar: top level, or under the conversation it came from. */
export interface NestedRow {
  readonly workspace: Workspace;
  /** 0 for a top-level conversation, 1 for a sub-conversation shown under its parent. */
  readonly depth: 0 | 1;
  /** The sub-conversations a top-level row has, shown or folded. */
  readonly children: readonly Workspace[];
}

/** The conversations above `workspace`, nearest first; an older core names only the parent. */
function ancestorsOf(workspace: Workspace): readonly string[] {
  return (
    workspace.ancestorWorkspaceIds ??
    (workspace.parentWorkspaceId === undefined ? [] : [workspace.parentWorkspaceId])
  );
}

/**
 * The nearest conversation above `workspace` that is still listed: its parent, or, once the
 * parent was closed, the conversation the parent came from, and so on (ADR-0666). Undefined for a
 * top-level conversation, or one with no listed conversation above it.
 */
export function nearestListedAncestor<T extends Workspace>(
  workspace: Workspace,
  listed: ReadonlyMap<string, T>,
): T | undefined {
  for (const id of ancestorsOf(workspace)) {
    const ancestor = listed.get(id);
    if (ancestor !== undefined) return ancestor;
  }
  return undefined;
}

/**
 * The top-level conversation `workspace` shows under: the last of its nearest listed ancestors,
 * followed up the list. The sidebar has one level, so a sub-conversation of a sub-conversation
 * shows beside its parent. A conversation in a cycle of parents shows at the top level.
 */
function rootOf(workspace: Workspace, listed: ReadonlyMap<string, Workspace>): string {
  const seen = new Set([workspace.workspaceId]);
  let current = workspace;
  for (;;) {
    const above = nearestListedAncestor(current, listed);
    if (above === undefined) return current.workspaceId;
    if (seen.has(above.workspaceId)) return workspace.workspaceId;
    seen.add(above.workspaceId);
    current = above;
  }
}

/**
 * The sidebar's rows (ADR-0666): each top-level conversation in the list's order, followed by its
 * sub-conversations in theirs unless it is folded. A sub-conversation whose parent is not listed,
 * such as one whose parent was closed, shows under its nearest listed ancestor, so it never reads
 * as a conversation of its own; one with none stays at the top level.
 */
export function nestedRows(
  ordered: readonly Workspace[],
  folded: ReadonlySet<string>,
): NestedRow[] {
  const listed = new Map(ordered.map((workspace) => [workspace.workspaceId, workspace]));
  const roots = new Map(
    ordered.map((workspace) => [workspace.workspaceId, rootOf(workspace, listed)]),
  );
  const rows: NestedRow[] = [];
  for (const workspace of ordered) {
    if (roots.get(workspace.workspaceId) !== workspace.workspaceId) continue;
    const children = ordered.filter(
      (child) =>
        child.workspaceId !== workspace.workspaceId &&
        roots.get(child.workspaceId) === workspace.workspaceId,
    );
    rows.push({ workspace, depth: 0, children });
    if (!folded.has(workspace.workspaceId))
      for (const child of children) rows.push({ workspace: child, depth: 1, children: [] });
  }
  return rows;
}

/**
 * The sub-conversations an unfold shows: those of every parent folded in `before` and open in
 * `after`, so their rows open their space as they fade in, as folding closes it (ADE motion,
 * "Moving a row").
 */
export function revealedRows(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  rows: readonly NestedRow[],
): ReadonlySet<string> {
  const unfolded = new Set([...before].filter((workspaceId) => !after.has(workspaceId)));
  return new Set(
    rows
      .filter((row) => row.depth === 0 && unfolded.has(row.workspace.workspaceId))
      .flatMap((row) => row.children.map((child) => child.workspaceId)),
  );
}

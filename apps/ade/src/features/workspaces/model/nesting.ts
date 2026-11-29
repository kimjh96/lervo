import type { Workspace } from "./types";

/** A conversation's place in the sidebar: top level, or under the conversation it came from. */
export interface NestedRow {
  readonly workspace: Workspace;
  /** 0 for a top-level conversation, 1 for a sub-conversation shown under its parent. */
  readonly depth: 0 | 1;
  /** The sub-conversations a top-level row has, shown or folded. */
  readonly children: readonly Workspace[];
}

/**
 * The sidebar's rows (ADR-0666): each top-level conversation in the list's order, followed by its
 * sub-conversations in theirs unless it is folded. A sub-conversation whose parent is not listed,
 * such as one whose parent was closed, stays at the top level.
 */
export function nestedRows(
  ordered: readonly Workspace[],
  folded: ReadonlySet<string>,
): NestedRow[] {
  const listed = new Set(ordered.map((workspace) => workspace.workspaceId));
  const under = (workspace: Workspace) =>
    workspace.parentWorkspaceId !== undefined && listed.has(workspace.parentWorkspaceId);
  const rows: NestedRow[] = [];
  for (const workspace of ordered) {
    if (under(workspace)) continue;
    const children = ordered.filter((child) => child.parentWorkspaceId === workspace.workspaceId);
    rows.push({ workspace, depth: 0, children });
    if (!folded.has(workspace.workspaceId))
      for (const child of children) rows.push({ workspace: child, depth: 1, children: [] });
  }
  return rows;
}

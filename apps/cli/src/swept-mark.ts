// The conversation sweep's mark on a workspace's launch records (ADR-0695), apart from the
// owner's \`retiredAt\`, so a mention never brings back what the owner removed.

/**
 * Where the sweep stands with a workspace: \`retiring\` while it removes the worktree, \`retired\`
 * once it is gone. It carries what a restore needs. Unlike the rest of a launch record it holds a
 * path: the worktree's, on this host, which a restore recreates.
 */
export interface SweptMark {
  state: "retiring" | "retired";
  at: string;
  path: string;
  branch: string;
  head: string;
  /** The copy of the worktree's workstream file the sweep made, or null. */
  workstreamCopy: string | null;
}

export function isSweptMark(value: unknown): value is SweptMark {
  const mark = value as Record<string, unknown> | null;
  return (
    mark !== null &&
    typeof mark === "object" &&
    (mark.state === "retiring" || mark.state === "retired") &&
    ["at", "path", "branch", "head"].every((key) => typeof mark[key] === "string") &&
    (mark.workstreamCopy === null || typeof mark.workstreamCopy === "string")
  );
}

// The line that tells a session of a registered repository, unasked, which linked worktree still
// holds a self-contained hook. That hook is old code and cannot say so itself. The resident lists
// the worktrees beside the health projection; a prompt only looks again at the ones it names.
import type {
  OperatingAttentionReportV1,
  RepositoryHealthProjectionV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import { checkoutHookState, MAXIMUM_NAMED_WORKTREES } from "./linked-worktree-hook-attention.js";
import { terminalHookRepairCommand } from "./terminal-integration-repair.js";

type OutdatedWorktreeHooks = NonNullable<RepositoryHealthProjectionV1["outdatedWorktreeHooks"]>;

/** The line's budget, beside the health section's own; a longer command becomes a pointer. */
const MAXIMUM_LINE_BYTES = 360;

/** What the projection keeps of the report's item; nothing while no worktree is known outdated. */
export function outdatedWorktreeHooks(attention: Pick<OperatingAttentionReportV1, "items">): {
  outdatedWorktreeHooks?: OutdatedWorktreeHooks;
} {
  const item = attention.items.find(({ kind }) => kind === "linked_worktree_hooks_outdated");
  if (item?.kind !== "linked_worktree_hooks_outdated" || !item.outdated) return {};
  const paths = item.worktrees.filter(({ state }) => state === "outdated").map(({ path }) => path);
  return { outdatedWorktreeHooks: { count: item.outdated, paths } };
}

export function validOutdatedWorktreeHooks(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const { count, paths } = value as Partial<OutdatedWorktreeHooks>;
  return (
    Array.isArray(paths) &&
    paths.length <= MAXIMUM_NAMED_WORKTREES &&
    paths.every((path) => typeof path === "string" && path.startsWith("/")) &&
    Number.isSafeInteger(count) &&
    count! >= paths.length
  );
}

/** The line, or null once the named worktrees were updated and no other is counted. */
export async function outdatedWorktreeHookLine(
  hooks: OutdatedWorktreeHooks | undefined,
): Promise<string | null> {
  if (hooks === undefined) return null;
  const states = await Promise.all(hooks.paths.map((path) => checkoutHookState(path)));
  const still = hooks.paths.filter((_, index) => states[index] === "outdated");
  const count = hooks.count - (hooks.paths.length - still.length);
  if (count <= 0) return null;
  const first = still[0];
  if (first !== undefined) {
    const line = messageText("context.outdatedWorktreeHooks", {
      count,
      command: terminalHookRepairCommand(first),
    });
    if (Buffer.byteLength(line) <= MAXIMUM_LINE_BYTES) return line;
  }
  return messageText("context.outdatedWorktreeHooksPointer", { count });
}

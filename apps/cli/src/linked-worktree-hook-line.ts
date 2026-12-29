// The line that tells a session of a registered repository, unasked, which linked worktree holds a
// self-contained hook, or hooks a cut-off write left. Those cannot say so themselves. The resident
// lists the worktrees beside the health projection; a prompt only looks again at the ones it names.
import type {
  OperatingAttentionReportV1,
  RepositoryHealthProjectionV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import {
  checkoutHookState,
  linkedWorktreeHookCommand,
  MAXIMUM_NAMED_WORKTREES,
} from "./linked-worktree-hook-attention.js";

type OutdatedWorktreeHooks = NonNullable<RepositoryHealthProjectionV1["outdatedWorktreeHooks"]>;

/** The line's budget, beside the health section's own; a longer command becomes a pointer. */
const MAXIMUM_LINE_BYTES = 360;

/** What the projection keeps of the report's item; nothing while no worktree has a known repair. */
export function outdatedWorktreeHooks(attention: Pick<OperatingAttentionReportV1, "items">): {
  outdatedWorktreeHooks?: OutdatedWorktreeHooks;
} {
  const item = attention.items.find(({ kind }) => kind === "linked_worktree_hooks_outdated");
  if (item?.kind !== "linked_worktree_hooks_outdated") return {};
  const count = (item.interrupted ?? 0) + (item.outdated ?? 0);
  if (count === 0) return {};
  const paths = item.worktrees.filter(({ command }) => command !== null).map(({ path }) => path);
  return { outdatedWorktreeHooks: { count, paths } };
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
  const commands = await Promise.all(
    hooks.paths.map(async (path) => {
      const state = await checkoutHookState(path);
      return state === "none" || state === "launcher"
        ? null
        : linkedWorktreeHookCommand(path, state);
    }),
  );
  const still = commands.filter((command) => command !== null);
  const count = hooks.count - (hooks.paths.length - still.length);
  if (count <= 0) return null;
  const first = still[0];
  if (first !== undefined) {
    const line = messageText("context.outdatedWorktreeHooks", {
      count,
      command: first,
    });
    if (Buffer.byteLength(line) <= MAXIMUM_LINE_BYTES) return line;
  }
  return messageText("context.outdatedWorktreeHooksPointer", { count });
}

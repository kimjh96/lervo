// The linked worktrees of a repository whose terminal hooks an upgrade must repair. A self-contained
// hook runs the program in its own file, so it answers as the version of Lervo that wrote it did;
// every other generation runs the host's current runtime (ADR-0539, ADR-0708). A write that was cut
// off can leave hooks of two versions, or none that runs. The registered repository's
// sessions and its attention report name it. Nothing here writes: the hook files belong to that
// checkout's branch.
import { lstat, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

import type {
  LinkedWorktreeHooksOutdatedAttentionItemV1,
  LinkedWorktreeHookV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";
import {
  describeKnowledgeMaterializationOwner,
  inspectTerminalIntegration,
  TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
  TERMINAL_HOOK_RUNTIME_PATH,
} from "@lervo/repository-knowledge";

import {
  interruptedHookRepairCommand,
  terminalHookRepairCommand,
} from "./terminal-integration-repair.js";
import { listWorktrees } from "./workspace-start-effects.js";

/** Worktrees one report names; the counts still cover the rest. */
export const MAXIMUM_NAMED_WORKTREES = 16;

/** Lervo's own checkouts, such as the knowledge store's view, stand here; no session runs there. */
const REPOSITORY_STATE_DIRECTORY = ".lervo/state";

/** A repository's linked worktrees by their hook; `unlisted` when Git could not list them. */
export type LinkedWorktreeHooks =
  | {
      readonly status: "listed";
      readonly interrupted: string[];
      readonly outdated: string[];
      readonly unreadable: string[];
    }
  | { readonly status: "unlisted" };

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Whether a write was cut off in the checkout and its hooks are not current. The write's own marker
 * answers first, so a checkout without one costs a single look. A write still running settles on
 * its own. One whose record cannot be read is `unreadable`: the recovery command refuses it.
 */
async function cutOffWithOldHooks(
  checkoutRoot: string,
): Promise<"no" | "interrupted" | "unreadable"> {
  try {
    const owner = await describeKnowledgeMaterializationOwner({ repositoryRoot: checkoutRoot });
    if (owner.state !== "interrupted") return "no";
    if ((await inspectTerminalIntegration(checkoutRoot)).status === "current") return "no";
    return owner.journal === "readable" ? "interrupted" : "unreadable";
  } catch {
    return "unreadable";
  }
}

/**
 * What a checkout's tracked hooks are. The size of the runtime file tells a self-contained program
 * from a launcher, so no file of several megabytes is read for that.
 */
export async function checkoutHookState(
  checkoutRoot: string,
): Promise<"none" | "launcher" | LinkedWorktreeHookV1["state"]> {
  const cutOff = await cutOffWithOldHooks(checkoutRoot);
  if (cutOff !== "no") return cutOff;
  try {
    const entry = await lstat(resolve(checkoutRoot, TERMINAL_HOOK_RUNTIME_PATH));
    if (!entry.isFile()) return "unreadable";
    return entry.size > TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES ? "outdated" : "launcher";
  } catch (error) {
    return absent(error) ? "none" : "unreadable";
  }
}

/** The command that repairs the hooks of a checkout in this state, or null when none is known to. */
export function linkedWorktreeHookCommand(
  path: string,
  state: LinkedWorktreeHookV1["state"],
): string | null {
  if (state === "unreadable") return null;
  return state === "interrupted"
    ? interruptedHookRepairCommand(path)
    : terminalHookRepairCommand(path);
}

/** Whether the root is a Git checkout; without one there is no worktree to list. */
async function hasGitDirectory(repositoryRoot: string): Promise<boolean> {
  return lstat(resolve(repositoryRoot, ".git")).then(
    () => true,
    (error: unknown) => !absent(error),
  );
}

export async function readLinkedWorktreeHooks(
  repositoryRoot: string,
): Promise<LinkedWorktreeHooks> {
  if (!(await hasGitDirectory(repositoryRoot)))
    return { status: "listed", interrupted: [], outdated: [], unreadable: [] };
  let linked: string[];
  try {
    // Git names worktrees by their real paths.
    const root = await realpath(repositoryRoot);
    const state = `${resolve(root, REPOSITORY_STATE_DIRECTORY)}${sep}`;
    linked = [...(await listWorktrees(repositoryRoot)).paths].filter(
      (path) => path !== root && !path.startsWith(state),
    );
  } catch {
    return { status: "unlisted" };
  }
  const states = await Promise.all(
    linked.sort().map(async (path) => ({ path, state: await checkoutHookState(path) })),
  );
  const named = (wanted: LinkedWorktreeHookV1["state"]) =>
    states.filter(({ state }) => state === wanted).map(({ path }) => path);
  return {
    status: "listed",
    interrupted: named("interrupted"),
    outdated: named("outdated"),
    unreadable: named("unreadable"),
  };
}

/** One item for the repository, or none while no linked worktree's hooks need a repair. */
export function linkedWorktreeHookAttentionItems(
  hooks: LinkedWorktreeHooks | null | undefined,
): LinkedWorktreeHooksOutdatedAttentionItemV1[] {
  if (hooks === null || hooks === undefined) return [];
  const listed = hooks.status === "listed";
  const { interrupted, outdated, unreadable } = listed
    ? hooks
    : { interrupted: [], outdated: [], unreadable: [] };
  if (listed && interrupted.length + outdated.length + unreadable.length === 0) return [];
  const named = (paths: string[], state: LinkedWorktreeHookV1["state"]) =>
    paths.map((path) => ({ path, state, command: linkedWorktreeHookCommand(path, state) }));
  return [
    {
      schemaVersion: 1,
      kind: "linked_worktree_hooks_outdated",
      itemId: "linked_worktree_hooks_outdated",
      state: "observed",
      worktrees: [
        ...named(interrupted, "interrupted"),
        ...named(outdated, "outdated"),
        ...named(unreadable, "unreadable"),
      ].slice(0, MAXIMUM_NAMED_WORKTREES),
      interrupted: listed ? interrupted.length : null,
      outdated: listed ? outdated.length : null,
      unreadable: listed ? unreadable.length : null,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: messageText("attention.linkedWorktreeHooks.instruction", {
        listing: listed ? "listed" : "unlisted",
        interrupted: interrupted.length,
        outdated: outdated.length,
        unreadable: unreadable.length,
      }),
    },
  ];
}

/** The next step, for whichever agent of the repository reads it first. */
export function linkedWorktreeHookStep(item: LinkedWorktreeHooksOutdatedAttentionItemV1): {
  actor: string;
  waitingSince: string | null;
  recommendation: string;
} {
  const first = item.worktrees.find(({ command }) => command !== null);
  return {
    actor: "agent",
    waitingSince: null,
    recommendation:
      item.outdated === null
        ? messageText("attention.linkedWorktreeHooks.unlistedNext")
        : first === undefined
          ? messageText("attention.linkedWorktreeHooks.unreadableNext", {
              path: item.worktrees[0]?.path ?? "",
            })
          : messageText("attention.linkedWorktreeHooks.repairNext", {
              command: first.command ?? "",
              more: (item.interrupted ?? 0) + item.outdated - 1,
            }),
  };
}

export function linkedWorktreeHookSummary(
  item: LinkedWorktreeHooksOutdatedAttentionItemV1,
): string {
  return messageText("attention.linkedWorktreeHooks.summary", {
    listing: item.outdated === null ? "unlisted" : "listed",
    interrupted: item.interrupted ?? 0,
    outdated: item.outdated ?? 0,
    unreadable: item.unreadable ?? 0,
    paths: item.worktrees.map(({ path }) => path).join(", "),
  });
}

import { create } from "zustand";

import type { Workspace } from "./types";

/** One ending of a sub-conversation's work whose close failed, and why. */
interface Unclosed {
  readonly workspaceId: string;
  readonly doneAt: string;
  readonly code: string;
}

/**
 * The finished sub-conversations Lervo could not close, for a reason the core never heard of: the
 * closing code did not load, a session did not stop, or the core did not answer. What the core
 * itself refuses it lists for the person, so it is not here. The start screen shows them until the
 * person dismisses them.
 */
export const useUnclosed = create<{
  failures: readonly Unclosed[];
  /** Drops the failures the notice speaks of; one with another reason is shown next. */
  dismiss: (code: string) => void;
}>((set) => ({
  failures: [],
  dismiss: (code) =>
    set(({ failures }) => ({ failures: failures.filter((failure) => failure.code !== code) })),
}));

/** Forgets the workspace's failure, once its close is tried again. */
export function forgetUnclosed(workspaceId: string): void {
  useUnclosed.setState(({ failures }) =>
    failures.some((failure) => failure.workspaceId === workspaceId)
      ? { failures: failures.filter((failure) => failure.workspaceId !== workspaceId) }
      : {},
  );
}

/** Notes that the close of this ending failed. */
export function noteUnclosed(failure: Unclosed): void {
  forgetUnclosed(failure.workspaceId);
  useUnclosed.setState(({ failures }) => ({ failures: [...failures, failure] }));
}

/**
 * What the notice shows: the first reason, and the conversations it keeps open. One that is gone,
 * or whose work came back since, is no longer a finished conversation left open.
 */
export function unclosedNotice(
  failures: readonly Unclosed[],
  workspaces: readonly Workspace[],
): { readonly code: string; readonly workspaces: readonly Workspace[] } | null {
  const open = failures.flatMap(({ workspaceId, doneAt, code }) =>
    workspaces
      .filter((workspace) => workspace.workspaceId === workspaceId && workspace.doneAt === doneAt)
      .map((workspace) => ({ workspace, code })),
  );
  const code = open[0]?.code;
  if (code === undefined) return null;
  return {
    code,
    workspaces: open.filter((item) => item.code === code).map(({ workspace }) => workspace),
  };
}

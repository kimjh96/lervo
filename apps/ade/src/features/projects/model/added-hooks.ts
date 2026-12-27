import type { ApplicationResults, ProjectTerminalHooks } from "@lervo/session-host-contract";
import { create } from "zustand";

/** An added project and what the core did with its provider hooks, when there is something to say. */
export interface AddedHooks {
  readonly projectId: string;
  readonly name: string;
  readonly root: string;
  readonly hooks: Exclude<ProjectTerminalHooks, { status: "current" }>;
}

/**
 * What adding the last project did with its provider hooks, which the start screen shows until the
 * person dismisses it, adds another project, or removes this one. Undoing the hooks is the start
 * screen's, in its notice's own chunk.
 */
export const useAddedHooks = create<{ added: AddedHooks | null; dismiss: () => void }>((set) => ({
  added: null,
  dismiss: () => set({ added: null }),
}));

/** Keeps what adding `project` did with its hooks; an older core, or hooks already there, say nothing. */
export function noteAddedHooks(project: ApplicationResults["project.add"]): void {
  const hooks = project.terminalHooks ?? null;
  useAddedHooks.setState({
    added:
      hooks === null || hooks.status === "current"
        ? null
        : { projectId: project.projectId, name: project.displayName, root: project.root, hooks },
  });
}

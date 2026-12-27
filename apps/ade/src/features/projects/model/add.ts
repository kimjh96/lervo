import { create } from "zustand";

import {
  type ApplicationCommands,
  type Choosers,
  failureCode,
  type ListCache,
  type ProjectMemory,
} from "../../../ports";
import { reloadWorkspaces } from "../../workspaces/model";
import { noteAddedHooks } from "./added-hooks";
import { closeProjectSheet, selectProject } from "./controller";

/** The adapters adding a project uses. */
export interface AddDependencies {
  readonly commands: ApplicationCommands;
  readonly lists: ListCache;
  readonly memory: ProjectMemory;
  readonly choosers: Choosers;
}

interface AddStore {
  /** Where clones and new projects go, once the core answered. */
  readonly location: string | null;
  /** What the core is adding now, if anything. */
  readonly adding: "folder" | "clone" | "new" | null;
  /** The code of the last add that failed, until the next try. */
  readonly failure: string | null;
}

export const useAddStore = create<AddStore>(() => ({
  location: null,
  adding: null,
  failure: null,
}));

/**
 * Closes the "Clone Repository" or "New Project" window when it could not load, and keeps why as
 * the add's failure, which shows where the person started adding.
 */
export function addUnavailable(code: string): void {
  closeProjectSheet();
  useAddStore.setState({ failure: code });
}

/**
 * Adds a project, reloads the lists, and selects it, so the switcher shows it at once. Returns its
 * ID and manifest name, or null after recording the failure's code.
 */
export async function addProject(
  dependencies: AddDependencies,
  adding: NonNullable<AddStore["adding"]>,
  arguments_: Record<string, unknown>,
): Promise<{ projectId: string; name: string } | null> {
  useAddStore.setState({ adding, failure: null });
  try {
    const added = await dependencies.commands.run("project.add", arguments_);
    await reloadWorkspaces(dependencies.commands, dependencies.lists).catch(() => undefined);
    selectProject(dependencies.memory, added.projectId);
    noteAddedHooks(added);
    return { projectId: added.projectId, name: added.name };
  } catch (failure) {
    useAddStore.setState({ failure: failureCode(failure) });
    return null;
  } finally {
    useAddStore.setState({ adding: null });
  }
}

/** Adds a folder the person dropped or chose as a project. */
export function addFolder(dependencies: AddDependencies, path: string) {
  return addProject(dependencies, "folder", { source: "folder", path });
}

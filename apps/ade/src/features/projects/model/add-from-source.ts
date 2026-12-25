import { type ApplicationCommands, failureCode } from "../../../ports";
import { type AddDependencies, addProject, useAddStore } from "./add";
import type { ProjectSource } from "./sources";

// What only the "Clone Repository" and "New Project" window does. It stays out of the feature's
// index, so it loads with the window's chunk and not with the start screen (ADE performance, "Size").

/** Reads the projects location, so a clone or a new project shows where it goes. */
export async function readLocation(commands: ApplicationCommands): Promise<void> {
  const { path } = await commands.run("projects.location", {});
  useAddStore.setState({ location: path });
}

/** Opens the folder panel and keeps the chosen folder as the projects location. */
export async function chooseLocation(dependencies: AddDependencies, title: string) {
  const path = await dependencies.choosers.folder(title);
  if (path === null) return;
  try {
    const result = await dependencies.commands.run("projects.location", { path });
    useAddStore.setState({ location: result.path, failure: null });
  } catch (failure) {
    useAddStore.setState({ failure: failureCode(failure) });
  }
}

/** Forgets a failure the person turned away from. */
export function clearAddFailure(): void {
  if (useAddStore.getState().failure !== null) useAddStore.setState({ failure: null });
}

/** Clones a link, or creates a new project, in the projects location. */
export function addFromSource(dependencies: AddDependencies, source: ProjectSource) {
  const into = useAddStore.getState().location;
  const location = into === null ? {} : { into };
  return source.kind === "clone"
    ? addProject(dependencies, "clone", { source: "clone", url: source.url, ...location })
    : addProject(dependencies, "new", { source: "new", name: source.name, ...location });
}

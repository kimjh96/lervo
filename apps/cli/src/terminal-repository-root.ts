import { nearestProjectRoot } from "./project-root-search.js";

export async function resolveTerminalRepositoryRoot(start: string): Promise<string> {
  const root = await nearestProjectRoot(start);
  if (root === null)
    throw new Error("No initialized Lervo repository contains the hook working directory.");
  return root;
}

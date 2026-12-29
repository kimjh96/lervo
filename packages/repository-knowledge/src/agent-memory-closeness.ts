/**
 * How closely a read, write, or action concerns what an entry is about. Pure.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";
import { knowledgeGlobMatch, type KnowledgeDeliveryTrigger } from "./knowledge-delivery-scope.js";

/**
 * `itself`: the scope names the act, or the very file or folder, or a pattern for it. `above`: it
 * only names a folder the file is somewhere under, or editing in general.
 */
export type AgentMemoryCloseness = "itself" | "above";

const plain = (path: string) => path.replace(/\/$/u, "");

function globCloseness(glob: string, path: string): AgentMemoryCloseness | null {
  if (knowledgeGlobMatch(glob, path) === null) return null;
  return /[*?]/u.test(glob) || plain(glob) === plain(path) ? "itself" : "above";
}

/** How closely the entry's files or paths concern any of `paths`; null when they do not. */
export function agentMemoryPathCloseness(
  { files, paths: globs }: AgentMemoryEntry["scope"],
  paths: readonly string[],
): AgentMemoryCloseness | null {
  if (files !== undefined) return files.some((file) => paths.includes(file)) ? "itself" : null;
  let closest: AgentMemoryCloseness | null = null;
  for (const glob of globs)
    for (const path of paths) {
      const closeness = globCloseness(glob, path);
      if (closeness === "itself") return closeness;
      closest ??= closeness;
    }
  return closest;
}

/**
 * How closely `trigger` concerns the entry's scope, or null when it does not; an unscoped entry
 * never rides on an action.
 */
export function agentMemoryCloseness(
  { scope }: Pick<AgentMemoryEntry, "scope">,
  trigger: KnowledgeDeliveryTrigger,
): AgentMemoryCloseness | null {
  switch (trigger.kind) {
    case "action":
      return scope.actions.includes(trigger.action) ? "itself" : null;
    case "read":
      return agentMemoryPathCloseness(scope, trigger.paths);
    case "write":
    case "written":
      return (
        agentMemoryPathCloseness(scope, trigger.paths) ??
        (scope.actions.includes("edit") ? "above" : null)
      );
    default:
      return null;
  }
}

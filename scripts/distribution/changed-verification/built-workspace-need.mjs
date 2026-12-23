import { staticCheckUnaffected } from "./static-verification-plan.mjs";
import { createChangedRuntimeVerificationPlan } from "./verification-plan.mjs";

/**
 * Whether a change can reach nothing that runs built or compiled code: neither static check, and no
 * test. The runtime plan escalates a path a test may load without an import, such as a Markdown
 * asset inside a package, and that change is never unneeded. For the rest, Vitest walks the whole
 * module graph only to select no file, and the build before it is read by no later command: the
 * documentation check runs from sources.
 */
export function builtWorkspaceUnneeded(changedPaths) {
  return (
    staticCheckUnaffected(changedPaths) &&
    createChangedRuntimeVerificationPlan(changedPaths).mode === "related"
  );
}

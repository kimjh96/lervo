import type { ProjectStorage } from "@lervo/project-storage";

import { clearRepositoryWatchIssues } from "./repository-watch-state.js";
import { subscribeKnowledgeWakeups } from "./knowledge-worker-wakeups.js";
import { watchFiles } from "./resident-file-watch.js";
import { watchResidentInputs } from "./resident-input-watch.js";

/**
 * ADR-0694: the watch issues a Hub change wait could raise. The Hub is retired, so nothing raises
 * them again; a resident clears any an earlier release left, so they never stay as attention.
 */
const RETIRED_HUB_WATCH_ISSUES = [
  "hub_knowledge_changes_unavailable",
  "hub_runtime_changes_unavailable",
  "hub_upgrade_required",
] as const;

/**
 * ADR-0602: every signal that can give a resident work, wired once. Events and repository edits
 * coalesce through the caller's debounce; the projection inputs, the host hold store and this
 * checkout's owner fence each have their own handler. The resident arms no timer for any of them,
 * so a ref'd message port keeps a foreground host alive while it waits, at no cost.
 */
export function wireResidentWakes(input: {
  storage: ProjectStorage;
  subscribe?: (notify: () => void, lastVerdictIsOwner: () => boolean) => () => void;
  ownsQueue: () => boolean;
  projection: boolean;
  onChange: () => void;
  onProjectionInput: () => void;
  onHoldStore: () => void;
  onOwnerFence: () => void;
  onProviderAdmission?: () => void;
  onDecisionStore?: () => void;
  /** Host-local continuity inputs outside every other watch, and the handler for their change. */
  continuityInputs?: readonly string[];
  onContinuityInput?: () => void;
}): {
  stop(): Promise<void>;
} {
  const keepAlive = new MessageChannel();
  keepAlive.port1.on("message", () => undefined);
  const unsubscribe = input.subscribe
    ? input.subscribe(input.onChange, input.ownsQueue)
    : subscribeKnowledgeWakeups(input.storage, input.onChange, undefined, input.ownsQueue);
  const inputs = watchResidentInputs({
    repositoryRoot: input.storage.paths.repositoryRoot,
    projection: input.projection,
    onProjectionInput: input.onProjectionInput,
    onHoldStore: input.onHoldStore,
    onOwnerFence: input.onOwnerFence,
    ...(input.onProviderAdmission === undefined
      ? {}
      : { onProviderAdmission: input.onProviderAdmission }),
    ...(input.onDecisionStore === undefined ? {} : { onDecisionStore: input.onDecisionStore }),
  });
  const root = input.storage.paths.repositoryRoot;
  const cleared = clearRepositoryWatchIssues(root, RETIRED_HUB_WATCH_ISSUES);
  const continuity =
    input.continuityInputs === undefined || input.continuityInputs.length === 0
      ? null
      : watchFiles(input.continuityInputs, input.onContinuityInput ?? (() => undefined));
  return {
    stop: async () => {
      unsubscribe?.();
      continuity?.stop();
      await inputs.stop();
      await cleared;
      keepAlive.port1.close();
    },
  };
}

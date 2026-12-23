import { useCallback, useSyncExternalStore } from "react";

import { useHostReplacement } from "../../../ports";
import { type HostFeature, hostKnows } from "./update";

/** Whether the session host the last connection reached knows `feature`'s request. */
export function useHostKnows(feature: HostFeature): boolean {
  const replacement = useHostReplacement();
  const identity = useSyncExternalStore(
    (changed) => replacement.onIdentity(changed),
    () => replacement.identity,
  );
  return hostKnows(identity, feature);
}

/**
 * Asks, at each call, whether the session host reached now knows `feature`'s request. It is for
 * a reader that outlives a connection, which another session host's arrival must not restart.
 */
export function useAskHostKnows(feature: HostFeature): () => boolean {
  const replacement = useHostReplacement();
  return useCallback(() => hostKnows(replacement.identity, feature), [replacement, feature]);
}

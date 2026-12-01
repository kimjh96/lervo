import { useSyncExternalStore } from "react";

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

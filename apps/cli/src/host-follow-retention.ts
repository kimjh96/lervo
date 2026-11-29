import type { HostFollowCycleDependencies } from "./host-follow-cycle-contract.js";
import { readFollowState } from "./host-follow-state.js";
import { retentionOverBound, type HostFollowRetention } from "./host-retention-report.js";
import { retainHostReleases } from "./host-upgrade.js";

/**
 * ADR-0665: retention after a finished follower pass, which can write new Node runtimes. The
 * install this process runs stays pinned. The report counts the passes in a row that left
 * installs or runtimes above their bound, from the last pass this host recorded.
 */
export async function followPassRetention(
  dependencies: HostFollowCycleDependencies,
): Promise<HostFollowRetention> {
  const report = await retainHostReleases(dependencies.upgrade, async () => [
    await dependencies.runningInstallRoot(),
  ]);
  const recorded = await readFollowState(dependencies.upgrade.layout).catch(() => null);
  const prior = recorded?.lastPass?.retention?.overBoundPasses ?? 0;
  return { ...report, overBoundPasses: retentionOverBound(report) ? prior + 1 : 0 };
}

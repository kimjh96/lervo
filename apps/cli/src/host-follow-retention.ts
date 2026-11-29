import type { HostFollowCycleDependencies } from "./host-follow-cycle-contract.js";
import { readFollowState } from "./host-follow-state.js";
import { retentionOverBound, type HostFollowRetention } from "./host-retention-report.js";
import { retainHostReleases } from "./host-upgrade.js";

/**
 * ADR-0665: retention after a finished follower pass, which can write new Node runtimes. The
 * install this process runs stays pinned. The report counts the passes in a row that left
 * retention above its bound, from the last pass this host recorded; when the recorded state is
 * unreadable, the count starts again here and `countReset` says so.
 */
export async function followPassRetention(
  dependencies: HostFollowCycleDependencies,
): Promise<HostFollowRetention> {
  const report = await retainHostReleases(dependencies.upgrade, async () => [
    await dependencies.runningInstallRoot(),
  ]);
  let prior = 0;
  let countReset: HostFollowRetention["countReset"];
  try {
    prior =
      (await readFollowState(dependencies.upgrade.layout)).lastPass?.retention?.overBoundPasses ??
      0;
  } catch {
    countReset = "follow_state_invalid";
  }
  return {
    ...report,
    overBoundPasses: retentionOverBound(report) ? prior + 1 : 0,
    ...(countReset === undefined ? {} : { countReset }),
  };
}

import { REPOSITORY_OWNER_HOLD_CODE } from "./host-follow-policy.js";
import type {
  HostFollowPass,
  HostFollowRepositoryResult,
  HostFollowRunPass,
} from "./host-follow-state.js";

/**
 * The follower's own record of the last pass that ran a repository, read from the pass it
 * recorded before. A held entry's record carries forward; a run entry becomes the record, timed by
 * its own `finishedAt`, or by the recorded pass's for an entry of an earlier CLI. Undefined when
 * the follower never recorded a pass that ran it.
 */
function lastRunPassOf(
  repositoryRoot: string,
  recorded: HostFollowPass | null,
): HostFollowRunPass | undefined {
  const previous = recorded?.repositories.find((item) => item.repositoryRoot === repositoryRoot);
  if (recorded === null || previous === undefined) return undefined;
  if (previous.code === REPOSITORY_OWNER_HOLD_CODE) return previous.lastRunPass;
  return {
    finishedAt: previous.finishedAt ?? recorded.finishedAt,
    outcome: previous.outcome,
    code: previous.code,
    blockedStages: previous.blockedStages ?? [],
  };
}

/**
 * ADR-0561: a held repository runs no command, so its entry carries the reasons of the last pass
 * that ran it, from follower state only, never from a file inside the repository. Other entries
 * are returned unchanged.
 */
export function withLastRunPass(
  entry: HostFollowRepositoryResult,
  recorded: HostFollowPass | null,
): HostFollowRepositoryResult {
  if (entry.code !== REPOSITORY_OWNER_HOLD_CODE) return entry;
  const lastRunPass = lastRunPassOf(entry.repositoryRoot, recorded);
  return lastRunPass === undefined ? entry : { ...entry, lastRunPass };
}

/** The status words for a held entry; they always name the pass time, never the present. */
export function heldPassText(entry: HostFollowRepositoryResult): string {
  const last = entry.lastRunPass;
  if (last === undefined) return "no recorded pass";
  if (last.blockedStages.length > 0)
    return `last pass (${last.finishedAt}) was blocked by ${last.blockedStages
      .map((item) => `${item.stage} (${item.reason})`)
      .join(", ")}`;
  return `last pass (${last.finishedAt}) was ${last.outcome}${last.code === null ? "" : ` (${last.code})`} with no blocked stage`;
}

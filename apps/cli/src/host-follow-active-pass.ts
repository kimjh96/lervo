import { readRepositoryHold } from "@lervo/repository-registry";
import type { HostFollowCycleDependencies } from "./host-follow-cycle-contract.js";
import { withLastRunPass } from "./host-follow-held-pass.js";
import { repositoryPassOrder, scheduleRepositoryRetry } from "./host-follow-policy.js";
import { followPassRetention } from "./host-follow-retention.js";
import type { ActiveCli } from "./host-follow-runtime.js";
import type { HostFollowPass } from "./host-follow-state.js";
import { runRepositoryPass } from "./host-repository-pass.js";

/*
 * ADR-0575: one repository pass with the active CLI, recorded as the follower's pass. Settling a
 * release, rolling it back, and retrying due repositories all run their passes through here.
 */

/** What a pass knows of the passes before it. */
export interface PassHistory {
  /** The last pass the follower recorded; a held repository carries its reasons from it. */
  recorded: HostFollowPass | null;
  /** A retry with the same CLI: recorded plan ids and failed attempts still count. */
  retry?: boolean;
  yieldToRelease?: (() => Promise<boolean>) | undefined;
}

/**
 * Runs `lervo upgrade` on the given repositories with the active CLI and schedules each retry.
 * Null when a stop or an outside signal cut the pass short; nothing is recorded then.
 * `yieldedRoots` names the repositories a newer release stopped the pass before (ADR-0589).
 */
export async function runPassWithActiveCli(
  dependencies: HostFollowCycleDependencies,
  roots: readonly string[],
  active: ActiveCli,
  history: PassHistory,
): Promise<{ pass: HostFollowPass; yieldedRoots: string[] } | null> {
  const { recorded, yieldToRelease } = history;
  const previous = history.retry === true ? recorded : null;
  const blockedPlanIds = new Map(
    (previous?.repositories ?? []).flatMap((repository) =>
      repository.outcome === "blocked" && repository.planId !== null
        ? [[repository.repositoryRoot, repository.planId] as const]
        : [],
    ),
  );
  const raw = await runRepositoryPass(roots, {
    run: dependencies.runRepositoryUpgrade,
    signal: dependencies.signal,
    blockedPlanIds,
    ...(yieldToRelease === undefined ? {} : { yieldToRelease }),
    repositoryHeld:
      dependencies.repositoryHeld ??
      (async (repositoryRoot) => (await readRepositoryHold(repositoryRoot)) !== null),
  });
  if (raw.outcome === "interrupted") return null;
  const retention = await followPassRetention(dependencies);
  const finishedAt = dependencies.upgrade.now();
  const pass: HostFollowPass = {
    cliTarget: active.target ?? "",
    version: active.version,
    finishedAt: finishedAt.toISOString(),
    outcome: raw.outcome,
    repositories: raw.repositories.map((entry) =>
      withLastRunPass(
        {
          ...scheduleRepositoryRetry(
            entry,
            previous?.repositories.find((item) => item.repositoryRoot === entry.repositoryRoot),
            finishedAt,
          ),
          finishedAt: finishedAt.toISOString(),
        },
        recorded,
      ),
    ),
    retention,
  };
  return { pass, yieldedRoots: raw.yieldedRoots ?? [] };
}

/**
 * A pass over every given repository; a release pass and a converging pass never yield. The
 * recorded pass only lends a held repository its last run's reasons; nothing else carries over.
 */
export async function passWithActiveCli(
  dependencies: HostFollowCycleDependencies,
  roots: readonly string[],
  active: ActiveCli,
  recorded: HostFollowPass | null,
): Promise<HostFollowPass | null> {
  return (await runPassWithActiveCli(dependencies, roots, active, { recorded }))?.pass ?? null;
}

/** ADR-0589: every registered repository, those left in Lervo debt last (ADR-0561). */
export async function passRepositories(
  dependencies: HostFollowCycleDependencies,
  lastPass: HostFollowPass | null,
): Promise<string[]> {
  return repositoryPassOrder(await dependencies.listRepositories(), lastPass);
}

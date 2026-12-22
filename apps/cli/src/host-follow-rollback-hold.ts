/**
 * ADR-0897: why the follower left a failed release active. A rollback lowers every repository to
 * the previous CLI, and a repository that already selected a newer record format would then be
 * refused by it. The hold names each such repository with the previous CLI's own answer.
 */
export interface HostFollowRollbackHold {
  code: HostFollowRollbackHoldCode;
  repositories: Array<{
    repositoryRoot: string;
    /** The previous CLI's refusal code, or null when it gave no answer. */
    readerCode: string | null;
  }>;
}

/** `unreadable`: the previous CLI refused a repository. `unverified`: it only failed to answer. */
const holdCodes = ["host_follow_rollback_unreadable", "host_follow_rollback_unverified"] as const;
export type HostFollowRollbackHoldCode = (typeof holdCodes)[number];

/** What one CLI install answers when asked to read a repository's record format. */
export type RepositoryReading =
  | { kind: "readable" }
  /** The repository has no Lervo store, so a rollback leaves nothing unread there. */
  | { kind: "absent" }
  | { kind: "refused"; code: string }
  /** No answer: it did not start, ran out of time, or answered in no known form. */
  | { kind: "unanswered" };

/** Asks the CLI at `executable` to read the repository; it changes nothing. */
export type RepositoryReadProbe = (
  executable: string,
  repositoryRoot: string,
  signal?: AbortSignal,
) => Promise<RepositoryReading>;

/** Null when the CLI at `executable` reads every repository, so the rollback may go on. */
export async function findRollbackHold(
  read: RepositoryReadProbe,
  executable: string,
  repositoryRoots: readonly string[],
  signal?: AbortSignal,
): Promise<HostFollowRollbackHold | null> {
  const repositories: HostFollowRollbackHold["repositories"] = [];
  for (const repositoryRoot of repositoryRoots) {
    const reading = await read(executable, repositoryRoot, signal);
    if (reading.kind === "refused") repositories.push({ repositoryRoot, readerCode: reading.code });
    if (reading.kind === "unanswered") repositories.push({ repositoryRoot, readerCode: null });
  }
  if (repositories.length === 0) return null;
  return {
    code: repositories.some((repository) => repository.readerCode !== null)
      ? "host_follow_rollback_unreadable"
      : "host_follow_rollback_unverified",
    repositories,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function validRollbackHold(value: unknown): value is HostFollowRollbackHold {
  return (
    isRecord(value) &&
    holdCodes.some((code) => code === value.code) &&
    Array.isArray(value.repositories) &&
    value.repositories.every(
      (repository) =>
        isRecord(repository) &&
        typeof repository.repositoryRoot === "string" &&
        (repository.readerCode === null || typeof repository.readerCode === "string"),
    )
  );
}

/**
 * The attention line of a hold: what stays active, which repositories hold it, what to do next.
 * `releaseRepository` is the GitHub repository the follower installs from, which the printed
 * command needs; the state names none before the first cycle.
 */
export function rollbackHoldAttention(
  tag: string,
  hold: HostFollowRollbackHold,
  releaseRepository: string | null,
): string {
  const repositories = hold.repositories
    .map(({ repositoryRoot, readerCode }) => `${repositoryRoot} (${readerCode ?? "no answer"})`)
    .join(", ");
  return `${hold.code}: ${tag} failed on this host and stays active, because the previous CLI ${
    hold.code === "host_follow_rollback_unreadable" ? "cannot read" : "did not say it can read"
  } ${repositories}. Publish a release that fixes ${tag}; the follower installs it, or run lervo host upgrade --from-release <tag> --repository ${releaseRepository ?? "<owner/name>"} --apply.`;
}

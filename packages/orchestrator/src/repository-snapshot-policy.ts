import { transientToolCacheDirectoryNames } from "@lervo/context";

export interface RepositorySnapshotPolicy {
  excludedDirectoryNames: readonly string[];
  excludedPaths: readonly string[];
  maxEntries: number;
  maxBytes: number;
  /** Absolute monotonic deadline, scoped to this capture rather than its cache identity. */
  deadlineMs?: number;
}

export const defaultRepositorySnapshotPolicy: RepositorySnapshotPolicy = Object.freeze({
  excludedDirectoryNames: Object.freeze([
    ".git",
    ".next",
    ".turbo",
    ".expo",
    ".gradle",
    ".cxx",
    ".vercel",
    ".cache",
    ...transientToolCacheDirectoryNames.filter((name) => name !== ".cache"),
    ".venv",
    "node_modules",
    "venv",
    "dist",
    "build",
    "build-device",
    "coverage",
    "Pods",
    "vendor",
  ]),
  excludedPaths: Object.freeze([".lervo/data", ".lervo/state", ".lervo/run"]),
  maxEntries: 20_000,
  maxBytes: 1024 * 1024 * 1024,
});

/** Where a capture failed. Many places share one code, so each names itself (ADR-1012). */
export type RepositorySnapshotFault =
  | "policy_invalid"
  | "root_unsafe"
  | "directory_unreadable"
  | "file_unreadable"
  | "file_changed"
  | "git_entry_unreadable"
  | "git_repository_unreadable"
  | "git_head_timed_out"
  | "git_head_unanswered"
  | "git_head_not_a_commit"
  | "git_head_unreadable"
  | "git_head_changed"
  | `git_ignored_${string}`;

export interface RepositorySnapshotErrorOptions extends ErrorOptions {
  fault?: RepositorySnapshotFault;
  /** The system's own code where no `cause` may carry it, as for Git, whose text stays out. */
  systemCode?: string;
}

/** A code or signal such as `EACCES` or `SIGKILL`, never free text. */
const SYSTEM_CODE = /^[A-Za-z0-9_]{1,40}$/u;

/** How many causes deep the system's code is looked for. */
const CAUSES = 3;

/** The code nearest the system: a reader that wraps an error gives it a wider code of its own. */
function deepestCode(cause: unknown): string | undefined {
  let found: string | undefined;
  let current = cause;
  for (let depth = 0; current instanceof Error && depth < CAUSES; depth += 1) {
    if ("code" in current && typeof current.code === "string") found = current.code;
    current = current.cause;
  }
  return found;
}

function faultName({ fault, systemCode, cause }: RepositorySnapshotErrorOptions) {
  if (fault === undefined) return undefined;
  const code = systemCode ?? deepestCode(cause);
  return code !== undefined && SYSTEM_CODE.test(code) ? `${fault}.${code}` : fault;
}

export class RepositorySnapshotError extends Error {
  /** The place that failed, then the system's code when it gave one: `file_unreadable.EACCES`. */
  readonly fault: string | undefined;

  constructor(
    message: string,
    options?: RepositorySnapshotErrorOptions,
    readonly code:
      | "repository_snapshot_limit_exceeded"
      | "repository_snapshot_deadline_exceeded"
      | "git_ignored_paths_unavailable"
      | "repository_snapshot_failed" = "repository_snapshot_failed",
  ) {
    super(message, options);
    this.name = "RepositorySnapshotError";
    this.fault = faultName(options ?? {});
  }
}

/** An entry that is no longer what the capture began to read. */
export const snapshotFileChanged = () =>
  new RepositorySnapshotError("Could not snapshot the repository file safely.", {
    fault: "file_changed",
  });

export const snapshotLimitExceeded = (limit: "file-count" | "byte") =>
  new RepositorySnapshotError(
    `The repository snapshot ${limit} limit was exceeded.`,
    undefined,
    "repository_snapshot_limit_exceeded",
  );

/** Throws the capture's typed deadline error once `deadlineMs` has passed. */
export function checkSnapshotDeadline(deadlineMs: number | undefined): void {
  if (deadlineMs !== undefined && performance.now() >= deadlineMs)
    throw new RepositorySnapshotError(
      "The repository snapshot deadline was exceeded.",
      undefined,
      "repository_snapshot_deadline_exceeded",
    );
}

export function resolveRepositorySnapshotPolicy(
  policy: RepositorySnapshotPolicy = defaultRepositorySnapshotPolicy,
): RepositorySnapshotPolicy {
  const resolved = {
    excludedDirectoryNames: [...policy.excludedDirectoryNames],
    excludedPaths: [...policy.excludedPaths],
    maxEntries: policy.maxEntries,
    maxBytes: policy.maxBytes,
    ...(policy.deadlineMs === undefined ? {} : { deadlineMs: policy.deadlineMs }),
  };
  if (
    (resolved.deadlineMs !== undefined && !Number.isFinite(resolved.deadlineMs)) ||
    !Number.isSafeInteger(resolved.maxEntries) ||
    resolved.maxEntries < 1 ||
    !Number.isSafeInteger(resolved.maxBytes) ||
    resolved.maxBytes < 1 ||
    resolved.excludedDirectoryNames.some(
      (name) =>
        name.length === 0 ||
        name === "." ||
        name === ".." ||
        name.includes("/") ||
        name.includes("\\"),
    ) ||
    resolved.excludedPaths.some(
      (path) =>
        path.length === 0 ||
        path.startsWith("/") ||
        path.endsWith("/") ||
        path.includes("\\") ||
        path.split("/").some((part) => part.length === 0 || part === "." || part === ".."),
    )
  ) {
    throw new RepositorySnapshotError("The repository snapshot policy is invalid.", {
      fault: "policy_invalid",
    });
  }
  return Object.freeze({
    ...resolved,
    excludedDirectoryNames: Object.freeze(resolved.excludedDirectoryNames),
    excludedPaths: Object.freeze(resolved.excludedPaths),
  });
}

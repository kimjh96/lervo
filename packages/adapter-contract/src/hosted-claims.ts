// Claims at first write (Lervo ADE coordination): what a provider's tool call is about to write,
// and Lervo's answer to it, which the provider's pre-tool hook carries back.

/** One path a write touches: a file, or a directory that covers every path below it. */
export interface HostedWriteTarget {
  /** Absolute, resolved against the session's working directory. */
  readonly path: string;
  readonly kind: "file" | "directory";
  /**
   * The shell word a parsed shell target was read from, so a refusal can show what Lervo took
   * for a path. File tools name their path exactly and carry none.
   */
  readonly operand?: string;
}

/**
 * A branch a shell command writes or starts work on, as the command names it: a `git push` to a
 * ref, or a detached switch or checkout of a remote-tracking branch. Git's names are kept as
 * written; Lervo resolves them with Git in `directory` before it judges the branch's holders.
 */
export interface HostedBranchTarget {
  readonly operation: "push" | "detach";
  /**
   * Where Git runs: the session's working directory after each `cd` and `git -C`. When one of
   * them cannot be read a push names the working directory itself and is not `resolvable`, and a
   * detach has no target.
   */
  readonly directory: string;
  /** The remote or URL a push names, or null when it names none. */
  readonly remote: string | null;
  /**
   * A push's source as written, such as `HEAD` or a branch; a detach's start point, such as
   * `origin/main`. Null for a push that names no refspec, or a deletion.
   */
  readonly source: string | null;
  /** A push's destination as written, or null when it follows the source or the upstream. */
  readonly destination: string | null;
  /**
   * False when a push's target cannot be read without running it: a shell expansion, a directory
   * that cannot be read, a pattern refspec, or a push of every branch, such as `--all` or
   * `--mirror`. A detach that cannot be read has no target, since it writes no branch.
   */
  readonly resolvable: boolean;
  /** The shell words the target was read from, for a refusal to show. */
  readonly operand: string;
  /**
   * For a push, each switch an earlier statement of the same command makes, in order, in any
   * directory; absent when there is none. A push that follows `HEAD` runs after them.
   */
  readonly headMoves?: readonly HostedHeadMove[];
}

/**
 * Where a switch moves `HEAD`, in Git's words as written: `branch` to one it names or creates from
 * `start`, `detached` onto `start`, `start` where Git decides whether the word is a branch, a
 * commit, or a path, `previous` for `-`, and `unread` for a word the shell expands. A `start` that
 * is null cannot be read either, which leaves the branch known and only its commit unknown.
 */
export type HostedHeadDestination =
  | { readonly kind: "branch"; readonly name: string; readonly start: string | null }
  | { readonly kind: "detached"; readonly start: string | null }
  | { readonly kind: "start"; readonly start: string }
  | { readonly kind: "previous" }
  | { readonly kind: "unread" };

/** A switch and where Git runs it, or null for a repository that cannot be told. */
export type HostedHeadMove = HostedHeadDestination & { readonly directory: string | null };

/**
 * A tool call's write intent: the tool's class, the targets found, and how they were found:
 * `exact` from a file tool's own field, `parsed` from a shell command, or `undetected` when an
 * operand could not be resolved, so the turn's end claims what changed. `branches` holds the
 * branches a shell command pushes to or detaches onto, when it names any.
 */
export interface HostedWriteIntent {
  readonly toolClass: "file" | "notebook" | "shell";
  readonly targets: readonly HostedWriteTarget[];
  readonly detection: "exact" | "parsed" | "undetected";
  readonly branches?: readonly HostedBranchTarget[];
}

/**
 * Lervo's answer to a write intent. `allow`: the paths are the conversation's. `deny`: another
 * conversation holds one, and `reason` tells the agent who and what to do next. `defer`: Lervo
 * could not decide in time, so the call goes ahead and Lervo checks it afterwards. An allowed or
 * deferred call may carry `notice`, which the agent reads as context: a check that did not finish,
 * or what Lervo found when it checked an earlier call afterwards.
 */
export type HostedClaimDecision =
  | { readonly decision: "allow" | "defer"; readonly notice?: string }
  | { readonly decision: "deny"; readonly reason: string };

/** The longest refusal reason or notice an answer carries to the agent. */
export const MAX_CLAIM_REASON_CHARACTERS = 2048;

/** A hosted-session adapter that reads its provider's tool calls and answers them for claims. */
export interface HostedClaimAnswering {
  /**
   * The tools whose calls the provider's pre-tool hook sends for claims, as the hook's matcher
   * takes them: tool names separated by `|`, such as `Edit|Write`.
   */
  readonly claimTools: string;
  /** The call's write intent, or null for a tool that writes nothing Lervo claims. */
  writeIntent(toolName: string, input: unknown, workingDirectory: string): HostedWriteIntent | null;
  /**
   * What the provider's pre-tool hook prints for `decision`. A refusal stops the call. An allowed
   * or deferred call never answers `allow`, so the owner's own permission settings still decide;
   * it carries only its notice, as context, when it has one.
   */
  claimAnswer(decision: HostedClaimDecision): string;
}

/** Whether `adapter` answers claims. */
export function answersClaims(adapter: object): adapter is HostedClaimAnswering {
  const candidate = adapter as Partial<HostedClaimAnswering>;
  return (
    typeof candidate.claimTools === "string" &&
    typeof candidate.writeIntent === "function" &&
    typeof candidate.claimAnswer === "function"
  );
}

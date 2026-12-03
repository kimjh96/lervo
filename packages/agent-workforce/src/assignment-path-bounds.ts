/**
 * An ADE conversation's assignment (Lervo ADE coordination): it starts with no paths and its live
 * lease grows by claims, so it alone may be created empty and hold more than 128 paths.
 */
export const CONVERSATION_TASK_TYPE = "repository.conversation";

/** The bound of every other assignment's expected paths. */
export const MAXIMUM_ASSIGNMENT_EXPECTED_PATHS = 128;

/** A conversation's bound when read: a sealed result's changed paths, at most 10,000. */
export const MAXIMUM_CONVERSATION_EXPECTED_PATHS = 10_000;

/**
 * How many paths this release writes into a conversation's lease: the reader bound. Readers of
 * 10,000 shipped in v0.63.0 and the fleet is one host past it, so a lease holds the files a
 * session changes and coalesces into folders only past 10,000 (pli_6441dba0).
 */
export const CONVERSATION_WRITE_PATH_LIMIT = MAXIMUM_CONVERSATION_EXPECTED_PATHS;

/**
 * A widened record leaves room below the 2 MiB state bound, so later completion, handoff, and
 * recovery writes of the same assignment still fit.
 */
export const MAXIMUM_WIDENED_ASSIGNMENT_BYTES = 1.5 * 1024 * 1024;

/** The most paths one widening call judges, so each scheduler lock hold stays short. */
export const MAXIMUM_CLAIM_PATHS_PER_CALL = 2_000;

export function isConversationTaskType(taskType: string): boolean {
  return taskType === CONVERSATION_TASK_TYPE;
}

/** The bound a reader accepts. */
export function maximumExpectedPaths(taskType: string): number {
  return isConversationTaskType(taskType)
    ? MAXIMUM_CONVERSATION_EXPECTED_PATHS
    : MAXIMUM_ASSIGNMENT_EXPECTED_PATHS;
}

/** The bound a writer of this release keeps. */
export function maximumWrittenExpectedPaths(taskType: string): number {
  return isConversationTaskType(taskType)
    ? CONVERSATION_WRITE_PATH_LIMIT
    : MAXIMUM_ASSIGNMENT_EXPECTED_PATHS;
}

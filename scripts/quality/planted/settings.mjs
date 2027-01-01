// The values of the trial. The time budget of a job, MINUTES, is the workflow's.

/** The Vitest configuration of the checks, so a test runs here as it does there. */
export const TEST_CONFIGURATION = "scripts/quality/ci-vitest.config.mjs";
/** How often a test has to fail with a fault, and pass without it. */
export const ROUNDS = 3;
/** Seconds that one run of several test files may take, and one of a single file after that. */
export const TESTS_LIMIT_S = 600;
export const ALONE_LIMIT_S = 240;
/** Seconds that one file of the sweep may take. */
export const SWEEP_LIMIT_S = 300;
/** Seconds that a build and an install may take. */
export const BUILD_LIMIT_S = 420;
export const INSTALL_LIMIT_S = 420;
/** Test files that run at once: as many as in a shard of the checks, and one in each sweep checkout. */
export const WORKERS = 2;
export const SWEEP_WORKERS = 1;
/** Characters kept of what a command and a failed test say. */
export const OUTPUT_KEPT = 3000;
export const REASON_KEPT = 300;
/** Bytes that Git may answer with. */
export const GIT_OUTPUT_LIMIT = 1_000_000_000;
/** Test files for one build change: readers of its outputs by the record, and files that name them. */
export const READERS = 24;
export const NAMERS = 16;
/** A fault missed by this many files is a known miss, and the sweep goes on without it. */
export const KNOWN_MISS_FILES = 5;
/** Where the transfer of the native files keeps them inside its artifact. */
export const NATIVE_FOLDER = "native";

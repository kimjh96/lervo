// The bounds of a run wait's runner (pli_0a33418a), named once. The CLI's entry runs the runner
// before the CLI loads, so the build refuses an entry above its byte bound: one that big has pulled
// the store or the CLI in. `scripts/measure-wait-runners.mjs` measures runners against the memory
// bound.

/** `dist/bin.js` in bytes: the entry and a wait's runner, which import Node and their files only. */
export const CLI_ENTRY_MAXIMUM_BYTES = 16 * 1024;

/**
 * The memory footprint of one runner while its program runs, in bytes: Node alone takes about
 * 12 MiB, and a runner measured 16 MiB on 2026-12-21, where one that loaded the CLI took 108 MiB.
 * Thirty waits at once stay within 600 MiB.
 */
export const WAIT_RUNNER_FOOTPRINT_MAXIMUM_BYTES = 20 * 1024 * 1024;

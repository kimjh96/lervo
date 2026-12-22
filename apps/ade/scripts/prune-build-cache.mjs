// Prunes the Rust build cache every worktree shares (`build-cache-prune.mjs`). The repository's
// pre-push check runs it with `--when-due`, which prunes at most once a day; by hand it is
// `pnpm --filter @lervo/ade prune:build-cache`. It holds the lock Cargo builds under, so nothing is
// removed from under a build. While a build runs it removes nothing, says so, and stays due.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { CARGO_LOCK, PROFILES, pruneBuildCache, pruneDue } from "./build-cache-prune.mjs";

/** The flag of the run that already holds Cargo's locks. */
const HOLDING = "--holding";
/** What the lock command answers when another process holds the lock. */
const BUSY = 75;

/** Where Cargo keeps the cache, as its own configuration resolves it. */
const buildDirectory = () =>
  JSON.parse(
    execFileSync("cargo", ["metadata", "--no-deps", "--offline", "--format-version=1"], {
      cwd: join(import.meta.dirname, ".."),
      encoding: "utf8",
      maxBuffer: 64 << 20,
      stdio: ["ignore", "pipe", "inherit"],
    }),
  ).build_directory;

/** `command` run under the lock `file`, or answering `BUSY` at once when it is held. */
const under = (file, command) =>
  process.platform === "darwin"
    ? ["lockf", "-k", "-s", "-t", "0", file, ...command]
    : ["flock", "-n", "-E", String(BUSY), file, ...command];

function prune(directory) {
  const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  const { before, after, caches, units } = pruneBuildCache(directory);
  process.stderr.write(
    `Rust build cache: ${gigabytes(before)} to ${gigabytes(after)}; dropped ${caches} incremental ` +
      `cache(s) and ${units} build(s) gone unused.\n`,
  );
}

/**
 * Runs this script again while it holds the lock of every profile the prune may empty. A profile
 * the cache does not have yet is locked too, so its first build waits instead of losing what it
 * wrote after the prune began (Bora on #2008).
 */
function pruneUnderLocks(directory) {
  for (const profile of PROFILES) mkdirSync(join(directory, profile), { recursive: true });
  const command = PROFILES.map((profile) => join(directory, profile, CARGO_LOCK)).reduceRight(
    (inner, file) => under(file, inner),
    [process.execPath, fileURLToPath(import.meta.url), HOLDING, directory],
  );
  const run = spawnSync(command[0], command.slice(1), { stdio: "inherit" });
  if (run.error) throw run.error;
  if (run.status === BUSY)
    process.stderr.write("Rust build cache: not pruned, a build is using it; still due.\n");
  else process.exitCode = run.status ?? 1;
}

const [flag, held] = process.argv.slice(2);
if (flag === HOLDING) prune(held);
else {
  const directory = buildDirectory();
  if (existsSync(directory) && (flag !== "--when-due" || pruneDue(directory)))
    pruneUnderLocks(directory);
}

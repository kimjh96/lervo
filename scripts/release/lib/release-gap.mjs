import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const versionPattern = /^\d+\.\d+\.\d+$/u;
export const RELEASE_CANDIDATE_BRANCH = "lervo/release-cli";

/**
 * Whether main is between a prepared release merge and its `v<version>` tag (ADR-0615). Only a
 * prepared release merge changes the CLI version on main, so an untagged version on main means
 * that window is open. Merging anything else then supersedes the revision the tag must name.
 * The tag is read from the remote, because a local clone may not have fetched it yet. Anything
 * that cannot be read reports `unknown`, which callers treat as closed to merging.
 */
export async function inspectReleaseGap({
  repositoryRoot,
  mainRef = "origin/main",
  remote = "origin",
  headRef = null,
  run = (args) => execFile("git", args, { cwd: repositoryRoot }),
}) {
  if (headRef === RELEASE_CANDIDATE_BRANCH)
    return { status: "clear", reason: "release_candidate", version: null, tag: null };
  let version;
  try {
    const { stdout } = await run(["show", `${mainRef}:apps/cli/package.json`]);
    version = JSON.parse(stdout).version;
  } catch {
    return { status: "unknown", reason: "main_version_unreadable", version: null, tag: null };
  }
  if (typeof version !== "string" || !versionPattern.test(version))
    return { status: "unknown", reason: "main_version_invalid", version: null, tag: null };
  const tag = `v${version}`;
  try {
    const { stdout } = await run(["ls-remote", "--tags", remote, `refs/tags/${tag}`]);
    return stdout.trim() === ""
      ? { status: "gap", reason: "release_tag_missing", version, tag }
      : { status: "clear", reason: "release_tagged", version, tag };
  } catch {
    return { status: "unknown", reason: "release_tag_unreadable", version, tag };
  }
}

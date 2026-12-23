import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";

import { builtWorkspaceUnneeded } from "./changed-verification/built-workspace-need.mjs";
import { collectChangedRepositoryPaths } from "./changed-verification/git-changes.mjs";
import {
  archiveVerificationBuild,
  recordVerificationBuild,
  restoreVerificationBuild,
  verificationBuildCurrent,
  verificationBuildInputDigest,
} from "./lib/verification-build-cache.mjs";

const builtOutputs = ["apps/cli/dist/bin.js", "apps/node-runtime/dist/bin.js"];
const gitMetadata = lstatSync(".git");
const run = (label, args, timeout) => {
  const result = spawnSync("pnpm", args, { stdio: "inherit", timeout });
  if (result.error)
    throw new Error(`Isolated verification ${label} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `Isolated verification ${label} exited ${result.status ?? "without a status"}.`,
    );
  }
};
if (gitMetadata.isFile()) run("install", ["install", "--frozen-lockfile", "--offline"], 300_000);
if (builtWorkspaceUnneeded(await collectChangedRepositoryPaths("."))) {
  console.log("Isolated verification build skipped: no later command reads it for this change.");
} else {
  prepareBuild();
}

/** Rebuilding identical inputs cannot change outputs, so a recorded or archived build is reused. */
function prepareBuild() {
  const digest = verificationBuildInputDigest(".");
  if (verificationBuildCurrent(".", digest, builtOutputs)) {
    console.log(`Isolated verification build reused for ${digest}.`);
  } else if (restoreVerificationBuild(".", digest, builtOutputs)) {
    recordVerificationBuild(".", digest);
    console.log(`Isolated verification build restored for ${digest}.`);
  } else {
    run("build", ["build"], 1_200_000);
    recordVerificationBuild(".", digest);
    archiveVerificationBuild(".", digest);
  }
}

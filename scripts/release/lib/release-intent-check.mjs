import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { loadReleaseIntents, ReleaseIntentError } from "./release-intent.mjs";
import { workspaceCatalog, workspaceClosure } from "./workspace-closure.mjs";

const execFile = promisify(execFileCallback);

async function git(repositoryRoot, args) {
  const result = await execFile("git", args, { cwd: repositoryRoot });
  return result.stdout.trim();
}

function releasedToolingPath(path) {
  return (
    [
      "scripts/distribution/render-runtime-service.mjs",
      "scripts/distribution/manage-runtime-service.mjs",
      "scripts/distribution/lib/runtime-service-management.mjs",
      "scripts/distribution/lib/node-cli-configuration-transition.mjs",
      "scripts/distribution/build-node-runtime-distribution.mjs",
      "scripts/distribution/check-node-runtime-distribution.mjs",
      "scripts/distribution/install-node-runtime-distribution.mjs",
      "scripts/distribution/verify-node-runtime-distribution.mjs",
      "scripts/distribution/lib/node-runtime-distribution.mjs",
      "scripts/distribution/lib/product-release-version.mjs",
      "packages/filesystem-durability/scripts/build-native.mjs",
      "packages/cas/scripts/build-native.mjs",
      "packages/cas/scripts/build-native-artifact.mjs",
      "scripts/shared/native-cas-contract.mjs",
      "scripts/shared/native-cas-artifact.mjs",
      "scripts/shared/native-addon-contract.mjs",
      "scripts/shared/native-addon-artifact.mjs",
      "scripts/shared/native-runtime-artifact.mjs",
      "scripts/shared/native-runtime-contract.mjs",
      "apps/cli/scripts/build-bundle.mjs",
      "apps/node-runtime/scripts/build-bundle.mjs",
      "scripts/distribution/lib/node-runtime-distribution-contract.mjs",
      "scripts/distribution/lib/runtime-distribution-sbom.mjs",
      "scripts/shared/cli-release-files.mjs",
      "scripts/shared/release-artifact-manifest.mjs",
      "scripts/release/lib/cli-native-components.mjs",
      "scripts/release/lib/cli-release-snapshot.mjs",
      "scripts/release/lib/cli-release-sbom.mjs",
      "scripts/distribution/native-runtime-transfer.mjs",
      "scripts/distribution/lib/native-runtime-transfer.mjs",
      "scripts/distribution/lib/native-runtime-restore.mjs",
      "scripts/distribution/lib/native-transfer-identity.mjs",
      "scripts/shared/native-file-sync-artifact.mjs",
      "scripts/shared/native-file-sync-contract.mjs",
      "scripts/distribution/native-file-sync-transfer.mjs",
      "scripts/distribution/lib/native-file-sync-transfer.mjs",
      "packages/schemas/scripts/compile-validators.mjs",
      "packages/schemas/scripts/coordinate-data-validators.mjs",
      "packages/schemas/scripts/primitive-enum-keyword.mjs",
      "packages/schemas/scripts/generate-validators.mjs",
      "scripts/shared/schema-validator-artifact.mjs",
      "scripts/shared/schema-validator-contract.mjs",
    ].includes(path) ||
    path.startsWith("packages/filesystem-durability/native/") ||
    path.startsWith("packages/cas/native/")
  );
}

function exempt(path) {
  return (
    path.startsWith("docs/") ||
    path.startsWith(".changes/") ||
    path.includes("/test/") ||
    /(?:^|\/)test\.[cm]?[jt]s$/u.test(path) ||
    /\.test\.[cm]?[jt]s$/u.test(path) ||
    [
      "scripts/release/commands/create-release-intent.mjs",
      "scripts/release/commands/check-release-intent.mjs",
      "scripts/release/commands/prepare-cli-release.mjs",
      "scripts/release/commands/check-cli-release-notes.mjs",
      "scripts/release/commands/tag-cli-release.mjs",
      "scripts/release/lib/release-intent.mjs",
      "scripts/release/lib/release-intent-check.mjs",
      "scripts/release/lib/release-preparation.mjs",
      "scripts/release/lib/markdown-mentions.mjs",
      "scripts/release/lib/release-notes.mjs",
      "scripts/release/lib/release-tag.mjs",
      ".github/workflows/release-preparation.yml",
      ".github/workflows/cli-release-matrix.yml",
    ].includes(path)
  );
}

export async function inspectReleaseIntent(input) {
  const repositoryRoot = resolve(input.repositoryRoot);
  const intents = await loadReleaseIntents(repositoryRoot);
  const manifest = JSON.parse(
    await readFile(resolve(repositoryRoot, "apps/cli/release-artifact-manifest.json"), "utf8"),
  );
  const bundledNames = new Set(
    manifest.bundle.workspacePackages.map((coordinate) =>
      coordinate.slice(0, coordinate.lastIndexOf("@")),
    ),
  );
  const catalog = await workspaceCatalog(repositoryRoot);
  // The committed manifest names what the last prepared build bundled (ADR-0572). The CLI's own
  // workspace dependencies cover a package bundled since then, and workspace apps that the bundle
  // inlines but the manifest does not list.
  const cliManifest = catalog.get("@lervo/cli")?.manifest ?? {};
  const cliWorkspaceDependencies = Object.keys({
    ...cliManifest.dependencies,
    ...cliManifest.devDependencies,
  }).filter((name) => catalog.has(name));
  const releaseArtifactDirectories = workspaceClosure(catalog, [
    ...bundledNames,
    ...cliWorkspaceDependencies,
    "@lervo/node-runtime",
    "@lervo/node-runtime-dependencies",
  ]);
  const changedSource = input.changedPaths
    ? [...input.changedPaths]
    : (
        await git(
          repositoryRoot,
          input.baseRevision
            ? ["diff", "--name-only", `${input.baseRevision}...HEAD`]
            : ["diff", "--name-only", "HEAD"],
        )
      ).split("\n");
  const changedPaths = changedSource.filter(Boolean).toSorted();
  const relevantIntents = input.baseRevision
    ? intents.filter((intent) => changedPaths.includes(intent.path))
    : intents;
  const publishablePaths = changedPaths.filter((path) => {
    if (exempt(path)) return false;
    if (releasedToolingPath(path)) return true;
    if (path.startsWith("apps/cli/src/") || path === "apps/cli/package.json") return true;
    return releaseArtifactDirectories.some(
      (directory) => path.startsWith(`${directory}/src/`) || path === `${directory}/package.json`,
    );
  });
  const diagnostics = [];
  if (publishablePaths.length > 0 && relevantIntents.length === 0)
    diagnostics.push("missing_release_intent");
  if (publishablePaths.length === 0 && relevantIntents.length > 0)
    diagnostics.push("unnecessary_release_intent");
  let breakingEvidence = false;
  if (input.baseRevision) {
    const messages = await git(repositoryRoot, [
      "log",
      "--format=%s%n%b",
      `${input.baseRevision}..HEAD`,
    ]);
    breakingEvidence = /(?:^[a-z]+(?:\([^)]*\))?!:|^BREAKING CHANGE:)/mu.test(messages);
  }
  if (breakingEvidence && !relevantIntents.some((intent) => intent.impact === "major"))
    diagnostics.push("breaking_evidence_requires_major_intent");
  return {
    schemaVersion: 1,
    inspectionKind: "cli_release_intent",
    valid: diagnostics.length === 0,
    publicPackage: "@lervo/cli",
    changedPathCount: changedPaths.length,
    publishablePathCount: publishablePaths.length,
    publishablePathDigests: publishablePaths.map(
      (path) =>
        // Paths remain local to the check output only as opaque digests.
        `sha256:${createHash("sha256").update(path).digest("hex")}`,
    ),
    intentIds: relevantIntents.map((intent) => intent.intentId),
    impacts: relevantIntents.map((intent) => intent.impact),
    breakingEvidence,
    diagnostics,
    exemptions: [
      "tests",
      "internal_refactor_outside_release_artifact_closures",
      "documentation",
      "release_management",
    ],
  };
}

export { ReleaseIntentError };

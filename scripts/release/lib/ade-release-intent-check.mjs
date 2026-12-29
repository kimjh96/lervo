import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { ADE_RELEASE_NOTES } from "../../shared/ade-version-files.mjs";
import { resolveReleaseCompletionComparison } from "./release-completion-check.mjs";
import { loadReleaseIntents, releaseTargets } from "./release-intent.mjs";
import { workspaceCatalog, workspaceClosure } from "./workspace-closure.mjs";

const execFile = promisify(execFileCallback);
const adePackage = releaseTargets.ade.package;
const adeDirectory = "apps/ade";
const adeIntentDirectory = releaseTargets.ade.directory;
const adeIntentPathPattern = /^\.changes\/ade\/relint_[a-f0-9]{24}\.yaml$/u;
const maximumComparisonCommits = 512;
// What the ADE build reads besides its Rust workspace members and its workspace packages: the web
// entry, its bundler configuration, and the manifests that carry the ADE's dependencies.
const adeBuildFiles = ["index.html", "vite.config.ts", "package.json", "Cargo.toml", "Cargo.lock"];
const adeBuildDirectories = ["src", "public"];
// What no build ships, also inside a directory it reads: documentation, release records, and tests.
// A Rust module keeps its tests in a `tests.rs` or a `tests` folder beside its source.
const unshippedPathPatterns = [
  /^docs\//u,
  /^\.changes\//u,
  /\/tests?\//u,
  /\/tests\.rs$/u,
  /(?:^|\/)test\.[cm]?[jt]s$/u,
  /\.test\.[cm]?[jt]sx?$/u,
];

async function git(repositoryRoot, args) {
  const result = await execFile("git", args, { cwd: repositoryRoot, maxBuffer: 1024 * 1024 });
  return result.stdout.trim();
}

function exempt(path) {
  return unshippedPathPatterns.some((pattern) => pattern.test(path));
}

async function cargoMembers(repositoryRoot) {
  const workspace = await readFile(resolve(repositoryRoot, adeDirectory, "Cargo.toml"), "utf8");
  const members = /\nmembers = \[([^\]]*)\]/u.exec(workspace)?.[1] ?? "";
  return [...members.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
}

/**
 * The directories whose files change what the installed ADE does (ADR-0615): the app's web entry
 * and Rust workspace, and every workspace package it bundles, with that package's own run-time
 * dependencies.
 */
async function adeBehaviorRoots(repositoryRoot) {
  const catalog = await workspaceCatalog(repositoryRoot);
  const manifest = catalog.get(adePackage)?.manifest;
  if (manifest === undefined) throw new Error(`${adePackage} is not a workspace package.`);
  const bundled = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter(
    (name) => catalog.has(name),
  );
  const members = await cargoMembers(repositoryRoot);
  return {
    files: adeBuildFiles.map((file) => `${adeDirectory}/${file}`),
    directories: [
      ...[...adeBuildDirectories, ...members].map((directory) => `${adeDirectory}/${directory}/`),
      ...workspaceClosure(catalog, bundled).map((directory) => `${directory}/`),
    ],
  };
}

// ADE preparation writes the current release note and deletes every pending ADE intent in one
// commit; any other deletion withdraws an intent. One log over the range finds every such commit.
async function consumedIntentCount(repositoryRoot, baseRevision) {
  const output = await git(repositoryRoot, [
    "log",
    "--no-renames",
    "--format=%x00%H",
    "--name-status",
    `${baseRevision}..HEAD`,
    "--",
    adeIntentDirectory,
  ]);
  const commits = output.split("\0").filter((entry) => entry.trim() !== "");
  if (commits.length > maximumComparisonCommits)
    throw new Error(
      `ADE release intent comparison exceeds ${maximumComparisonCommits} commits; provide a newer base revision.`,
    );
  let consumed = 0;
  for (const commit of commits) {
    const entries = commit
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf("\t");
        return { status: line.slice(0, separator), path: line.slice(separator + 1) };
      });
    const writesNotes = entries.some(
      (entry) => ["A", "M"].includes(entry.status) && entry.path === ADE_RELEASE_NOTES,
    );
    if (!writesNotes) continue;
    consumed += entries.filter(
      (entry) => entry.status === "D" && adeIntentPathPattern.test(entry.path),
    ).length;
  }
  return consumed;
}

/**
 * Whether a change to the ADE's behavior carries an ADE release intent (ADR-0615). It does when the
 * compared range adds an intent still pending in `.changes/ade/`, or when ADE preparation in that
 * range consumed one. Without a base, every pending ADE intent counts.
 */
export async function inspectAdeReleaseIntent(input) {
  const repositoryRoot = resolve(input.repositoryRoot);
  const comparison = await resolveReleaseCompletionComparison(input);
  const roots = await adeBehaviorRoots(repositoryRoot);
  const behaviorPaths = comparison.changedPaths.filter(
    (path) =>
      !exempt(path) &&
      (roots.files.includes(path) ||
        roots.directories.some((directory) => path.startsWith(directory))),
  );
  const pending = await loadReleaseIntents(repositoryRoot, "ade");
  const pendingIntents =
    comparison.baseRevision === null
      ? pending
      : pending.filter((intent) => comparison.changedPaths.includes(intent.path));
  const consumed =
    comparison.baseRevision === null
      ? 0
      : await consumedIntentCount(repositoryRoot, comparison.baseRevision);
  const missing = behaviorPaths.length > 0 && pendingIntents.length === 0 && consumed === 0;
  return {
    schemaVersion: 1,
    inspectionKind: "ade_release_intent",
    valid: !missing,
    disposition: missing
      ? "blocked"
      : behaviorPaths.length === 0
        ? "not_required"
        : pendingIntents.length > 0
          ? "intent_pending"
          : "release_prepared",
    comparison: {
      baseRevision: comparison.baseRevision,
      baseSource: comparison.baseSource,
      changedPathCount: comparison.changedPaths.length,
    },
    behaviorPaths,
    intentIds: pendingIntents.map((intent) => intent.intentId),
    consumedIntentCount: consumed,
    diagnostics: missing ? ["missing_ade_release_intent"] : [],
  };
}

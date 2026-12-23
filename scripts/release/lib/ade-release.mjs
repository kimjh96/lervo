// ADE release preparation (ADR-0615): one version for the interface, the shell, and the session
// host, the ADE's intents in `.changes/ade/`, and release notes that name the Lervo CLI the
// release needs. It reads and writes only ADE files, so no CLI release ever sees it.
import { execFile as execFileCallback } from "node:child_process";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { loadReleaseIntents, ReleaseIntentError } from "./release-intent.mjs";
import { renderChangeList } from "./release-notes.mjs";
import { compareVersions, nextCliVersion as nextVersion } from "./release-preparation.mjs";

const execFile = promisify(execFileCallback);
const adeTagReference = /^[a-f0-9]+\trefs\/tags\/ade-v(\d+\.\d+\.\d+)$/u;

/** The ADE versions in `git ls-remote --tags --refs` output; CLI tags (`v<version>`) are not. */
export function adeTaggedVersions(lsRemoteOutput) {
  return lsRemoteOutput.split("\n").flatMap((line) => {
    const match = adeTagReference.exec(line);
    return match === null ? [] : [match[1]];
  });
}

/**
 * The ADE versions the remote has tagged. A release can be tagged at its approved head before it
 * merges (ADR-0788), so main can name a version below a published tag. Any failure throws, so an
 * unread remote never passes.
 */
export async function remoteAdeTaggedVersions(root) {
  const result = await execFile("git", ["ls-remote", "--tags", "--refs", "origin"], {
    cwd: root,
    maxBuffer: 16 * 1024 * 1024,
  });
  return adeTaggedVersions(result.stdout);
}

export const adeReleaseNotesPath = ".changes/ade/current-release.md";
const packagePath = "apps/ade/package.json";
const tauriConfigPath = "apps/ade/src-tauri/tauri.conf.json";
const cargoWorkspacePath = "apps/ade/Cargo.toml";
const cargoLockPath = "apps/ade/Cargo.lock";

const versionPattern = /^\d+\.\d+\.\d+$/u;
const cliRangePattern = /^>=(\d+\.\d+\.\d+)$/u;
const notesMarker =
  /^<!-- lervo-release package="@lervo\/ade" version="(\d+\.\d+\.\d+)" schema="1" -->$/u;
const workspaceVersion = /(\[workspace\.package\][^[]*?\nversion = ")(\d+\.\d+\.\d+)(")/u;

async function text(root, path) {
  return readFile(resolve(root, path), "utf8");
}

async function exists(root, path) {
  try {
    await access(resolve(root, path));
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The members of the ADE's Cargo workspace. A crate with `src/main.rs` builds a program, which
 * carries the ADE's version; a library crate is only linked into those programs and carries none.
 */
async function workspaceCrates(root, workspace) {
  const members = /\nmembers = \[([^\]]*)\]/u.exec(workspace)?.[1] ?? "";
  return Promise.all(
    [...members.matchAll(/"([^"]+)"/gu)].map(async ([, member]) => {
      const manifestPath = `apps/ade/${member}/Cargo.toml`;
      const manifest = await text(root, manifestPath);
      return {
        name: /^name = "([^"]+)"$/mu.exec(manifest)?.[1] ?? null,
        manifestPath,
        program: await exists(root, `apps/ade/${member}/src/main.rs`),
        inheritsVersion: /^version\.workspace = true$/mu.test(manifest),
        namesVersion: /^version\b/mu.test(manifest),
      };
    }),
  );
}

/** Every place that carries the ADE's version, as found. */
export async function readAdeVersions(root) {
  const manifest = JSON.parse(await text(root, packagePath));
  const tauri = JSON.parse(await text(root, tauriConfigPath));
  const workspace = await text(root, cargoWorkspacePath);
  const lock = await text(root, cargoLockPath);
  const crates = await workspaceCrates(root, workspace);
  const locked = Object.fromEntries(
    crates
      .filter(({ program }) => program)
      .map(({ name }) => [
        name,
        new RegExp(`\\nname = "${name}"\\nversion = "([^"]+)"`, "u").exec(lock)?.[1] ?? null,
      ]),
  );
  return {
    package: manifest.version,
    tauri: tauri.version,
    cargo: workspaceVersion.exec(workspace)?.[2] ?? null,
    // A library that names a version would put a second copy of the ADE's version in Cargo.lock,
    // and a release prepared before the library existed would merge without updating that copy.
    misplaced: crates
      .filter(({ program, inheritsVersion, namesVersion }) =>
        program ? !inheritsVersion : namesVersion,
      )
      .map(({ manifestPath }) => manifestPath),
    locked,
    minimumCli: cliRangePattern.exec(manifest.engines?.lervo ?? "")?.[1] ?? null,
  };
}

/**
 * The files whose version differs from `apps/ade/package.json`, and the crate manifests that name a
 * version where they must not or do not inherit it where they must.
 */
export function adeVersionMismatches(versions) {
  const expected = versions.package;
  return [
    ...(versionPattern.test(expected ?? "") ? [] : [packagePath]),
    ...(versions.tauri === expected ? [] : [tauriConfigPath]),
    ...(versions.cargo === expected ? [] : [cargoWorkspacePath]),
    ...versions.misplaced,
    ...Object.entries(versions.locked)
      .filter(([, version]) => version !== expected)
      .map(([name]) => `${cargoLockPath} (${name})`),
  ];
}

/** The ADE's release notes: the version, the Lervo CLI it needs, and each change. */
export function renderAdeReleaseNotes(version, minimumCli, intents) {
  return [
    `<!-- lervo-release package="@lervo/ade" version="${version}" schema="1" -->`,
    "",
    `Needs the Lervo CLI ${minimumCli} or later.`,
    "",
    "## What's changed",
    "",
    ...renderChangeList(intents),
    "",
  ].join("\n");
}

const impactOrder = { patch: 0, minor: 1, major: 2 };

/**
 * The next ADE release from the pending ADE intents, or null when none is pending. A tagged version
 * is never prepared again (ADR-0788, as ADR-0767 decision 1a for the CLI): the next version must be
 * above every `ade-v` tag, or a release tagged before its merge would be prepared a second time.
 */
export async function planAdeRelease(root, { taggedVersions = remoteAdeTaggedVersions } = {}) {
  const intents = await loadReleaseIntents(root, "ade");
  if (intents.length === 0) return null;
  const versions = await readAdeVersions(root);
  const mismatches = adeVersionMismatches(versions);
  if (mismatches.length > 0)
    throw new ReleaseIntentError(
      "ade_version_mismatch",
      `ADE versions disagree before preparation: ${mismatches.join(", ")}.`,
    );
  if (versions.minimumCli === null)
    throw new ReleaseIntentError(
      "ade_minimum_cli_missing",
      `${packagePath} must name the Lervo CLI it needs as engines.lervo ">=<version>".`,
    );
  const impact = intents.reduce(
    (highest, intent) =>
      impactOrder[intent.impact] > impactOrder[highest] ? intent.impact : highest,
    "patch",
  );
  const version = nextVersion(versions.package, impact);
  const highestTagged = (await taggedVersions(root)).reduce(
    (highest, tagged) =>
      highest === null || compareVersions(tagged, highest) > 0 ? tagged : highest,
    null,
  );
  if (highestTagged !== null && compareVersions(version, highestTagged) <= 0)
    throw new ReleaseIntentError(
      "ade_version_already_tagged",
      `ADE tag ade-v${highestTagged} already exists and ${version} is not above it; merge the pull request that carries ade-v${highestTagged} before preparing again.`,
    );
  return {
    current: versions.package,
    version,
    impact,
    intents,
    notes: renderAdeReleaseNotes(version, versions.minimumCli, intents),
  };
}

/** Writes the planned version everywhere, replaces the notes, and consumes the intents. */
export async function applyAdeRelease(root, plan) {
  const manifest = JSON.parse(await text(root, packagePath));
  await writeFile(
    resolve(root, packagePath),
    `${JSON.stringify({ ...manifest, version: plan.version }, null, 2)}\n`,
  );
  const tauri = JSON.parse(await text(root, tauriConfigPath));
  await writeFile(
    resolve(root, tauriConfigPath),
    `${JSON.stringify({ ...tauri, version: plan.version }, null, 2)}\n`,
  );
  const workspace = await text(root, cargoWorkspacePath);
  await writeFile(
    resolve(root, cargoWorkspacePath),
    workspace.replace(workspaceVersion, `$1${plan.version}$3`),
  );
  let lock = await text(root, cargoLockPath);
  for (const { name, program } of await workspaceCrates(root, workspace)) {
    if (!program) continue;
    lock = lock.replace(
      new RegExp(`(\\nname = "${name}"\\nversion = ")[^"]+(")`, "u"),
      `$1${plan.version}$2`,
    );
  }
  await writeFile(resolve(root, cargoLockPath), lock);
  await writeFile(resolve(root, adeReleaseNotesPath), plan.notes);
  for (const intent of plan.intents) await rm(resolve(root, intent.path));
}

/**
 * Whether the ADE's release files agree: every version the same, and notes, when present, for
 * that version. Pending intents are allowed; preparation consumes them.
 */
export async function checkAdeRelease(root) {
  const versions = await readAdeVersions(root);
  const diagnostics = adeVersionMismatches(versions).map((path) => `ade_version_mismatch: ${path}`);
  if (versions.minimumCli === null) diagnostics.push("ade_minimum_cli_missing");
  let notes = null;
  try {
    notes = await text(root, adeReleaseNotesPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (notes !== null) {
    const version = notesMarker.exec(notes.split("\n", 1)[0])?.[1];
    if (version !== versions.package) diagnostics.push("ade_release_notes_version_mismatch");
  }
  const pending = await loadReleaseIntents(root, "ade");
  return {
    valid: diagnostics.length === 0,
    version: versions.package,
    pending: pending.length,
    diagnostics,
  };
}

/**
 * The `ade-v` tag for the prepared release at the current revision, or why there is none: files
 * that disagree, intents still pending, no notes, or a tag that already exists.
 */
export async function planAdeTag(root, tagExists) {
  const report = await checkAdeRelease(root);
  if (!report.valid) return { tag: null, reason: report.diagnostics[0] };
  if (report.pending > 0) return { tag: null, reason: "ade_release_intent_pending" };
  try {
    await text(root, adeReleaseNotesPath);
  } catch (error) {
    if (error?.code === "ENOENT") return { tag: null, reason: "ade_release_notes_missing" };
    throw error;
  }
  const tag = `ade-v${report.version}`;
  if (await tagExists(tag)) return { tag: null, reason: "ade_release_tagged" };
  return { tag, reason: null, message: `Lervo ADE ${report.version}` };
}

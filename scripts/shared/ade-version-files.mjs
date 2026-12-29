// The files an ADE release writes its version to, and whether a change to one of them is only that
// version. It imports nothing, so a CI job that installs no dependency can read it.

export const ADE_PACKAGE = "apps/ade/package.json";
export const ADE_TAURI_CONFIG = "apps/ade/src-tauri/tauri.conf.json";
export const ADE_CARGO_WORKSPACE = "apps/ade/Cargo.toml";
export const ADE_CARGO_LOCK = "apps/ade/Cargo.lock";
export const ADE_RELEASE_NOTES = ".changes/ade/current-release.md";

/** The files that name the ADE's version, apart from the release notes. */
export const ADE_VERSION_FILES = Object.freeze([
  ADE_PACKAGE,
  ADE_TAURI_CONFIG,
  ADE_CARGO_WORKSPACE,
  ADE_CARGO_LOCK,
]);

const versionLine = /^\s*"?version"?\s*[:=]\s*"/u;

/**
 * Whether two texts of a version file differ only in lines that name the version `from` before and
 * `to` after. A dependency's update also changes its checksum or its own version, so it does not pass.
 */
export function changedOnlyVersion(before, after, { from, to }) {
  const [old, now] = [before.split("\n"), after.split("\n")];
  return (
    old.length === now.length &&
    old.every(
      (line, index) =>
        line === now[index] ||
        (versionLine.test(line) &&
          line.includes(`"${from}"`) &&
          line.replace(`"${from}"`, `"${to}"`) === now[index]),
    )
  );
}

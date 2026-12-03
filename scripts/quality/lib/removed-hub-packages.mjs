// ADR-0694 (Hub removal, "CI check"): the retired Hub and its command packages must not return.
// The check reads repository paths and contents only; the caller lists the files.

export const removedHubPackages = Object.freeze([
  "hub",
  "hub-runtime",
  "hub-command",
  "hub-control",
  "hub-policy",
  "hub-sync",
  "hub-sync-sqlite",
  "hub-trace",
  "workspace-reservation-hub",
  "remote-command",
  "remote-command-sqlite",
  "remote-command-contract",
  "policy",
  "policy-sqlite",
  "policy-contract",
  "managed-provider-host",
]);

const appPackages = new Set(["hub", "hub-runtime"]);

export const removedHubDirectories = Object.freeze(
  removedHubPackages.map((name) => `${appPackages.has(name) ? "apps" : "packages"}/${name}/`),
);

// History names these packages: documents, release intents, and the generated release metadata.
const skippedDirectories = ["docs/", ".changes/"];
const skippedFiles = new Set([
  "apps/cli/release-artifact-manifest.json",
  "apps/cli/release-sbom.cdx.json",
]);

const nameAlternatives = removedHubPackages.join("|");
// A quoted name, optionally with a subpath: `"@lervo/hub"` or `'@lervo/hub-sync/store'`, never
// `"@lervo/hub-runtime"` for `hub`, because the closing quote or `/` must follow the name.
const quotedName = new RegExp(`["'\`]@lervo/(${nameAlternatives})(?:/[^"'\`\\s]*)?["'\`]`, "u");
const escapedRegexName = new RegExp(`@lervo\\\\/(${nameAlternatives})(?![\\w-])`, "u");
const importSpecifier = new RegExp(
  `(?:\\bfrom|\\bimport|\\brequire\\s*\\(|\\bimport\\s*\\(|\\bvi\\.(?:do)?mock\\s*\\()\\s*${quotedName.source}`,
  "u",
);

const sourceFile = /\.(?:ts|tsx|mjs|js)$/u;
const aliasFile = /(?:^|\/)(?:tsconfig[^/]*\.json|vitest\.config\.[cm]?[jt]s)$/u;

function isSkipped(path) {
  return skippedFiles.has(path) || skippedDirectories.some((prefix) => path.startsWith(prefix));
}

function isPackageManifest(path) {
  return path === "package.json" || path.endsWith("/package.json");
}

export function removedHubPackageViolations(files) {
  const violations = [];
  for (const { path, content } of files) {
    if (isSkipped(path)) continue;
    const directory = removedHubDirectories.find((prefix) => path.startsWith(prefix));
    if (directory !== undefined) {
      violations.push(`${path} is in the removed directory ${directory.slice(0, -1)}`);
      continue;
    }
    if (content === undefined) continue;
    if (isPackageManifest(path)) {
      const match = quotedName.exec(content);
      if (match) violations.push(`${path} names the removed package @lervo/${match[1]}`);
    } else if (aliasFile.test(path)) {
      const match = quotedName.exec(content) ?? escapedRegexName.exec(content);
      if (match) violations.push(`${path} has an alias for the removed package @lervo/${match[1]}`);
    } else if (sourceFile.test(path)) {
      const match = importSpecifier.exec(content);
      if (match) violations.push(`${path} imports the removed package @lervo/${match[1]}`);
    }
  }
  return violations;
}

export function needsRemovedHubPackageContent(path) {
  return (
    !isSkipped(path) && (isPackageManifest(path) || aliasFile.test(path) || sourceFile.test(path))
  );
}

import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { providerAdapterDependencyViolations } from "./lib/provider-adapter-dependents.mjs";
import { trackedPackages } from "./lib/tracked-packages.mjs";
import {
  needsRemovedHubPackageContent,
  removedHubPackageViolations,
} from "./lib/removed-hub-packages.mjs";

const root = resolve(import.meta.dirname, "../..");
const packageFiles = [];
const tracked = trackedPackages(root, ["apps", "packages"]);
for (const parent of ["apps", "packages"]) {
  for (const entry of await readdir(resolve(root, parent), { withFileTypes: true })) {
    if (!entry.isDirectory() || (tracked !== null && !tracked.has(`${parent}/${entry.name}`)))
      continue;
    packageFiles.push(resolve(root, parent, entry.name, "package.json"));
  }
}

const manifests = new Map();
const failures = [];
for (const file of packageFiles) {
  const manifest = JSON.parse(await readFile(file, "utf8"));
  if (manifests.has(manifest.name)) failures.push(`duplicate package name: ${manifest.name}`);
  manifests.set(manifest.name, {
    file,
    layer: file.includes("/apps/") ? "app" : "package",
    dependencies: Object.keys(manifest.dependencies ?? {}),
  });
}

const visiting = new Set();
const visited = new Set();
function visit(name, path = []) {
  if (visiting.has(name)) {
    failures.push(`production dependency cycle: ${[...path, name].join(" -> ")}`);
    return;
  }
  if (visited.has(name)) return;
  visiting.add(name);
  const manifest = manifests.get(name);
  for (const dependency of manifest?.dependencies ?? []) {
    if (manifests.has(dependency)) visit(dependency, [...path, name]);
  }
  visiting.delete(name);
  visited.add(name);
}
for (const name of manifests.keys()) visit(name);

for (const [name, manifest] of manifests) {
  for (const dependency of manifest.dependencies) {
    const target = manifests.get(dependency);
    if (manifest.layer === "package" && target?.layer === "app") {
      failures.push(`${name} package must not depend on ${dependency} app`);
    }
    if (
      name.endsWith("-contract") &&
      target !== undefined &&
      dependency !== "@lervo/schemas" &&
      !dependency.endsWith("-contract")
    )
      failures.push(`${name} contract must not depend on ${dependency} implementation`);
  }
}

failures.push(...providerAdapterDependencyViolations(manifests));

function dependsOn(name, target, seen = new Set()) {
  if (name === target) return true;
  if (seen.has(name)) return false;
  seen.add(name);
  return (manifests.get(name)?.dependencies ?? [])
    .filter((dependency) => manifests.has(dependency))
    .some((dependency) => dependsOn(dependency, target, seen));
}

const forbidden = new Map([
  ["@lervo/conversation-deliberation-sqlite", new Set(["@lervo/conversation-control"])],
  ["@lervo/deliberation-runtime", new Set(["@lervo/orchestrator"])],
]);
for (const [name, dependencies] of forbidden) {
  for (const dependency of dependencies) {
    if (dependsOn(name, dependency)) {
      failures.push(`${name} must not transitively depend on ${dependency}`);
    }
  }
}

// ADE convention (ADR-0613): the desktop interface reaches Lervo only through the session-host
// protocol, so it depends on no other workspace package except its own design system (ADR-0742).
const adeAllowedWorkspaceDependencies = new Set([
  "@lervo/design-tokens",
  "@lervo/session-host-contract",
  "@lervo/ui",
]);
for (const dependency of manifests.get("@lervo/ade")?.dependencies ?? []) {
  if (manifests.has(dependency) && !adeAllowedWorkspaceDependencies.has(dependency)) {
    failures.push(
      `@lervo/ade must not depend on ${dependency}; it reaches Lervo through the session-host protocol`,
    );
  }
}

// ADR-0742: the design system knows nothing of Lervo. `@lervo/ui` depends only on the tokens, and
// the tokens depend on no workspace package. Its catalog depends on the two (ADR-0760), and the
// ADE, which may not depend on the catalog, is held to its list above.
const designSystemWorkspaceDependencies = new Map([
  ["@lervo/design-tokens", new Set()],
  ["@lervo/ui", new Set(["@lervo/design-tokens"])],
  ["@lervo/catalog", new Set(["@lervo/design-tokens", "@lervo/ui"])],
]);
for (const [name, allowed] of designSystemWorkspaceDependencies) {
  for (const dependency of manifests.get(name)?.dependencies ?? []) {
    if (manifests.has(dependency) && !allowed.has(dependency)) {
      failures.push(
        `${name} must not depend on ${dependency}; the design system knows nothing of Lervo`,
      );
    }
  }
}

// ADR-0694: tracked files, plus new files Git does not ignore, must not bring a removed Hub
// package back. A tracked file deleted from the working tree is gone and is not checked.
const repositoryFiles = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
)
  .split("\0")
  .filter((path) => path.length > 0);
const removedPackageInputs = [];
for (const path of new Set(repositoryFiles)) {
  let content;
  try {
    content = needsRemovedHubPackageContent(path)
      ? await readFile(resolve(root, path), "utf8")
      : undefined;
  } catch (error) {
    if (error?.code === "ENOENT") continue;
    throw error;
  }
  removedPackageInputs.push({ path, content });
}
failures.push(...removedHubPackageViolations(removedPackageInputs));

if (failures.length > 0) {
  console.error([...new Set(failures)].join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Package production-boundary check passed (${manifests.size} packages)`);
}

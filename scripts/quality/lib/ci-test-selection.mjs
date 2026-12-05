import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";

/**
 * ADR-0725, decision 1: which test units a pull request runs. A unit is a workspace package under
 * `apps/` or `packages/`, or a directory under `scripts/`. A changed file selects its unit; a
 * package also selects every package that depends on it through a `workspace:` entry; a `scripts/`
 * directory follows the packages its files name. Any other path, an unknown diff, and every event
 * but a pull request select the full suite, which `main` always runs.
 */
const UNIT = /^(?:apps|packages|scripts)\/[a-z0-9][a-z0-9._-]*$/u;
const PACKAGE_PATH = /^((?:apps|packages)\/[^/]+)\//u;
const SCRIPTS_PATH = /^(scripts\/[^/]+)\//u;
const DOCUMENTATION = /^docs\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.md$/u;
// What the Vitest configuration and the CI planner load: a change there can change every result.
const TEST_TOOLCHAIN =
  /^scripts\/quality\/(?:ci-vitest\.config\.mjs|ci-test-durations\.json|lib\/test-[a-z-]+\.mjs|lib\/ci-test-(?!shadow-)[a-z-]+\.[cm]?js)$/u;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
/** Units whose tests read the repository at large; they run on every selection. */
export const ALWAYS_SELECTED = ["scripts/quality"];
/** Release intent files are read by the release tooling's tests. */
const RELEASE_INTENT = /^\.changes\//u;
/**
 * Repository files outside every unit, with the units whose tests read them. The test input
 * ledgers of run 47498972938 recorded these readers, and no other test file read them. Any other
 * path outside the units selects the full suite.
 */
export const RECORDED_READERS = {
  ".prettierignore": ["packages/repository-knowledge-runtime", "scripts/quality"],
  "scripts/code-convention-reviews.json": ["scripts/quality"],
  ".github/PULL_REQUEST_TEMPLATE.md": ["scripts/quality"],
  "AGENTS.md": ["scripts/evaluation", "scripts/quality"],
};
/** The same ledgers recorded these readers of documentation Markdown. */
const DOCUMENTATION_READERS = ["scripts/evaluation", "scripts/quality"];
const ADE_SPECIFICATION = /^docs\/specifications\/execution\/product-surfaces\/ade-/u;

/** Whether `units` is a valid selection to hand to the test runner. */
export function validCiTestUnits(units) {
  return (
    Array.isArray(units) &&
    units.length > 0 &&
    units.length <= 256 &&
    units.every((unit) => typeof unit === "string" && UNIT.test(unit)) &&
    new Set(units).size === units.length
  );
}

/**
 * The workspace graph at `repositoryRoot`: each package directory with its name and workspace
 * dependencies; each `scripts/` directory with the package directories its files name; and each
 * package with the units its test files name, since a test can run another unit's built files
 * without declaring it, as node-runtime's supervision tests run `apps/cli/dist/bin.js`.
 */
export function readCiTestWorkspace(repositoryRoot) {
  const tracked = execFileSync("git", ["ls-files", "-z", "apps", "packages", "scripts"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
  const packages = {};
  for (const path of tracked) {
    const match = /^((?:apps|packages)\/[^/]+)\/package\.json$/u.exec(path);
    if (!match) continue;
    const manifest = JSON.parse(readFileSync(resolve(repositoryRoot, path), "utf8"));
    const dependencies = new Set();
    for (const field of DEPENDENCY_FIELDS)
      for (const [name, version] of Object.entries(manifest[field] ?? {}))
        if (String(version).startsWith("workspace:")) dependencies.add(name);
    packages[match[1]] = { name: manifest.name, dependencies: [...dependencies].sort() };
  }
  const scriptsDirectories = new Set(tracked.flatMap((path) => SCRIPTS_PATH.exec(path)?.[1] ?? []));
  const scripts = {};
  const packageTests = {};
  for (const path of tracked) {
    if (!/\.(?:[cm]?[jt]sx?|json|sh)$/u.test(path)) continue;
    const scriptsDirectory = SCRIPTS_PATH.exec(path)?.[1];
    const packageDirectory = PACKAGE_PATH.exec(path)?.[1];
    const testFile =
      packageDirectory !== undefined &&
      (path.startsWith(`${packageDirectory}/test/`) || /\.test\.tsx?$/u.test(path));
    if (scriptsDirectory === undefined && !testFile) continue;
    const absolute = resolve(repositoryRoot, path);
    if (!existsSync(absolute)) continue;
    const text = readFileSync(absolute, "utf8");
    if (scriptsDirectory !== undefined) {
      const named = (scripts[scriptsDirectory] ??= new Set());
      for (const directory of namedPackages(text, packages)) named.add(directory);
      continue;
    }
    const named = (packageTests[packageDirectory] ??= new Set());
    for (const unit of namedUnits(text, dirname(path), packages, scriptsDirectories))
      if (unit !== packageDirectory) named.add(unit);
  }
  const sorted = (map) =>
    Object.fromEntries(Object.entries(map).map(([unit, named]) => [unit, [...named].sort()]));
  return { packages, scripts: sorted(scripts), packageTests: sorted(packageTests) };
}

/** The package directories a text names, by `@lervo/<name>` or by an `apps/` or `packages/` path. */
export function namedPackages(text, packages) {
  const byName = new Map(
    Object.entries(packages).map(([directory, { name }]) => [name, directory]),
  );
  const named = new Set();
  for (const [, name] of text.matchAll(/(@lervo\/[a-z0-9][a-z0-9-]*)/gu))
    if (byName.has(name)) named.add(byName.get(name));
  for (const [, directory] of text.matchAll(/\b((?:apps|packages)\/[a-z0-9][a-z0-9-]*)/gu))
    if (directory in packages) named.add(directory);
  return named;
}

/**
 * The units a test file at `directory` loads or runs: a package it imports or mocks by scope, a
 * package's built files by repository path (`apps/cli/dist/bin.js`), a script it runs by
 * repository path, and any unit by a relative path such as `../../cli/src/main.js`. Paths in
 * fixture data, such as `"apps/ade/src/app.tsx"`, name no unit.
 */
export function namedUnits(text, directory, packages, scriptsDirectories) {
  const byName = new Map(Object.entries(packages).map(([unit, { name }]) => [name, unit]));
  const named = new Set();
  const add = (unit) => {
    if (unit !== undefined && (unit in packages || scriptsDirectories.has(unit))) named.add(unit);
  };
  for (const [, name] of text.matchAll(
    /(?:\bfrom|\bimport\(|\brequire\(|\bvi\.mock\(|\bimport)\s*["'`](@lervo\/[a-z0-9][a-z0-9-]*)/gu,
  ))
    add(byName.get(name));
  for (const [, unit] of text.matchAll(
    /\b((?:apps|packages)\/[a-z0-9][a-z0-9-]*)\/(?:dist|bin)\//gu,
  ))
    add(unit);
  for (const [, unit] of text.matchAll(
    /\b(scripts\/[a-z0-9][a-z0-9._-]*)\/[\w./-]+\.(?:[cm]?js|sh)\b/gu,
  ))
    add(unit);
  for (const [, relative] of text.matchAll(/["'`]((?:\.\.\/)+[^"'`\s]+)/gu)) {
    const target = posix.normalize(posix.join(directory, relative));
    add(PACKAGE_PATH.exec(target)?.[1] ?? SCRIPTS_PATH.exec(target)?.[1]);
  }
  return named;
}

function full(reason) {
  return { testSelection: "full", testUnits: [], testSelectionReason: reason };
}

/** Every package directory that depends on one in `selected`, directly or through others. */
function dependents(selected, packages) {
  const byName = new Map(
    Object.entries(packages).map(([directory, { name }]) => [name, directory]),
  );
  const users = new Map();
  for (const [directory, { dependencies }] of Object.entries(packages))
    for (const name of dependencies) {
      const used = byName.get(name);
      if (used !== undefined) users.set(used, [...(users.get(used) ?? []), directory]);
    }
  const closed = new Set(selected);
  const pending = [...selected];
  while (pending.length > 0)
    for (const user of users.get(pending.pop()) ?? [])
      if (!closed.has(user)) {
        closed.add(user);
        pending.push(user);
      }
  return closed;
}

/**
 * The selection for one run. `paths` are the changed paths of the tested merge against its base,
 * or null when they are unknown; `workspace` is `readCiTestWorkspace` output for the revision.
 */
export function selectCiTests({ eventName, paths, workspace }) {
  if (eventName !== "pull_request") return full("not_a_pull_request");
  if (!Array.isArray(paths) || paths.length === 0) return full("changed_paths_unknown");
  const packages = new Set();
  const scripts = new Set(ALWAYS_SELECTED);
  const changedScripts = new Set();
  const readers = new Set();
  for (const path of paths) {
    if (DOCUMENTATION.test(path)) {
      for (const unit of DOCUMENTATION_READERS) readers.add(unit);
      if (ADE_SPECIFICATION.test(path)) readers.add("apps/ade");
      continue;
    }
    if (TEST_TOOLCHAIN.test(path)) return full("test_toolchain_changed");
    if (Object.hasOwn(RECORDED_READERS, path)) {
      // The reading test files run; nothing a package exports changed, so no dependent runs.
      for (const unit of RECORDED_READERS[path]) readers.add(unit);
      continue;
    }
    if (RELEASE_INTENT.test(path)) {
      scripts.add("scripts/release");
      changedScripts.add("scripts/release");
      continue;
    }
    const packageDirectory = PACKAGE_PATH.exec(path)?.[1];
    if (packageDirectory !== undefined) {
      // A package that no longer has a manifest was removed or renamed; its users changed too.
      if (!(packageDirectory in workspace.packages)) return full("package_unknown");
      packages.add(packageDirectory);
      continue;
    }
    const scriptsDirectory = SCRIPTS_PATH.exec(path)?.[1];
    if (scriptsDirectory !== undefined && scriptsDirectory in workspace.scripts) {
      scripts.add(scriptsDirectory);
      changedScripts.add(scriptsDirectory);
      continue;
    }
    return full("path_outside_units");
  }
  const selectedPackages = dependents(packages, workspace.packages);
  for (const [directory, named] of Object.entries(workspace.scripts))
    if (named.some((packageDirectory) => selectedPackages.has(packageDirectory)))
      scripts.add(directory);
  // A package's tests also run when a unit they load or run changed, declared or not. The
  // always-selected `scripts/quality` pulls in nothing unless it changed itself.
  for (const [directory, named] of Object.entries(workspace.packageTests ?? {}))
    if (named.some((unit) => selectedPackages.has(unit) || changedScripts.has(unit)))
      readers.add(directory);
  const testUnits = [...new Set([...selectedPackages, ...scripts, ...readers])].sort();
  if (!validCiTestUnits(testUnits)) return full("selection_invalid");
  return { testSelection: "affected", testUnits, testSelectionReason: "affected_units" };
}

/**
 * The Vitest `include` for a run. An unset or empty `written` keeps `baseInclude`, the full suite.
 * Otherwise it must be a valid unit list as the plan wrote it; anything else fails the shard
 * rather than running fewer tests than the plan chose. A shard that the sequencer gives no
 * selected file passes with none.
 */
export function ciTestInclude(written, baseInclude) {
  if (written === undefined || written === "") return { include: baseInclude };
  let units;
  try {
    units = JSON.parse(written);
  } catch {
    throw new Error("ci_test_selection_invalid");
  }
  if (!validCiTestUnits(units)) throw new Error("ci_test_selection_invalid");
  return {
    include: units.map((unit) =>
      unit.startsWith("scripts/") ? `${unit}/**/*.test.mjs` : `${unit}/**/*.test.ts`,
    ),
    passWithNoTests: true,
  };
}

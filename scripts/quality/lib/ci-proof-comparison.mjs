import dependencyKeys from "./ci-test-input-paths.cjs";
import { buildChange } from "./ci-proof-build.mjs";
import { ModuleComparison, countsByFunctions } from "./ci-proof-modules.mjs";
import { CI_TEST_UNCACHEABLE } from "./ci-test-ledger.mjs";

const { linkedDependencyName, storedDependencyId } = dependencyKeys;

/**
 * Whether a passed test file is still a proof for another tree (ADR-1183, decisions 1 and 2), or
 * every kind of change that ended it. It is pure: the record, and what differs between the trees,
 * arrive as data. In step 3 nothing reads the answer to choose, skip, or judge a test.
 */
export const PROOF_ENDED_BY = Object.freeze([
  "setup_changed",
  "environment_changed",
  "build_changed",
  "test_file_changed",
  "function_changed",
  "function_unknown",
  "load_changed",
  "export_changed",
  "import_gone",
  "new_module_runs",
  "module_gone",
  "input_changed",
  "listing_changed",
  "tree_changed",
  "absent_path_appeared",
  "dependency_changed",
  "manifest_changed",
  "unseen_input",
]);

/** A change to what runs or records the tests ends every proof (ADR-1183, decision 4). */
const SETUP =
  /^(?:\.github\/workflows\/code-quality\.yml|vitest\.config\.ts|(?:.*\/)?tsconfig[^/]*\.json|scripts\/quality\/(?:ci-vitest\.config\.mjs|lib\/(?:test-|ci-test-(?!shadow-)|ci-proof-(?:configuration|record|recorder|reporter)\.)[^/]*))$/u;
/** Reasons of the ledger that hide an input; the others only say that it lies outside the tree. */
const UNSEEN = new Set([
  CI_TEST_UNCACHEABLE.unobservedChild,
  CI_TEST_UNCACHEABLE.gitInRepository,
  CI_TEST_UNCACHEABLE.network,
  CI_TEST_UNCACHEABLE.moduleGraphUnavailable,
  CI_TEST_UNCACHEABLE.unobservedInput,
  CI_TEST_UNCACHEABLE.untrackedInput,
]);
const GIT = ".git:";
const PACKAGE = /^(?:apps|packages)\/[^/]+/u;
/** What of a package's manifest decides how its modules are found and read. */
const MANIFEST_FIELDS = ["type", "main", "module", "exports", "imports"];

const packageName = (key) => {
  const id = storedDependencyId(key);
  if (id === null) return linkedDependencyName(key);
  return id.slice(0, id.indexOf("@", 1)).replace("+", "/");
};
const partOf = (path) => PACKAGE.exec(path)?.[0] ?? path.split("/")[0];

const shapeOf = (text) => {
  const manifest = text === null ? {} : JSON.parse(text);
  return JSON.stringify(MANIFEST_FIELDS.map((field) => manifest[field] ?? null));
};

/** The files of the tree behind one recorded input: a built file stands for its sources. */
function sourcesOf(path, outputs, seen = new Set()) {
  if (!outputs.has(path)) return [path];
  if (seen.has(path)) return [];
  seen.add(path);
  return outputs.get(path).flatMap((source) => sourcesOf(source, outputs, seen));
}

/** A file built from sources that the ledger does not name, such as a native addon. */
const builtFromUnnamed = (path, outputs) => outputs.get(path)?.length === 0;

/**
 * Compares every proof of one tree with another. `trees`: from `compareTrees`. `outputs`: the
 * ledger's built files with their sources. `entries`: the source file of each workspace import.
 * `builders`: from `workspaceBuilders`, what makes built files.
 */
export function createProofComparison({ trees, outputs, entries, builders }) {
  const comparison = new ModuleComparison({ trees, entries });
  const setup = trees.changed.find((path) => SETUP.test(path)) ?? null;
  const build = buildChange(trees, builders);
  return { endedBy: (proof) => causesOf(proof, { trees, outputs, comparison, setup, build }) };
}

/** Whether the test used a built file, or something unseen that may be one. */
const usesBuild = (proof, outputs) =>
  [...proof.inputs, ...proof.trees, ...proof.listings.map(([path]) => path)].some((path) =>
    outputs.has(path),
  ) || proof.uncacheableReasons.some((reason) => UNSEEN.has(reason));

/**
 * `proof`: `{ file, modules, inputs, read, listings, trees, absent, dependencies, uncacheableReasons,
 * environmentChanged }`, where `modules` maps each module the test's process loaded to the functions
 * it ran there, or is `null` when nothing was recorded. Returns `[{ reason, detail }]`, one for each
 * kind of change; none means the proof holds.
 */
function causesOf(proof, { trees, outputs, comparison, setup, build }) {
  const causes = new Map();
  const end = (reason, detail) => {
    if (!causes.has(reason)) causes.set(reason, detail);
  };
  if (setup !== null) end("setup_changed", setup);
  if (proof.environmentChanged) end("environment_changed", proof.environmentChanged);
  if (build !== null && usesBuild(proof, outputs)) end("build_changed", build);
  if (trees.isChanged(proof.file)) end("test_file_changed", proof.file);

  const read = new Set(proof.read);
  const loaded = {
    modules: new Set(proof.inputs),
    packages: new Set(proof.dependencies.map(packageName)),
  };
  const touched = new Set([partOf(proof.file)]);
  for (const input of proof.inputs) {
    if (input.startsWith(GIT)) continue;
    if (builtFromUnnamed(input, outputs)) {
      const found = trees.changedBelow(partOf(input));
      if (found !== null) end("input_changed", found);
    }
    for (const path of sourcesOf(input, outputs)) {
      touched.add(partOf(path));
      if (path === proof.file || !trees.isChanged(path)) continue;
      const ran = path === input && !read.has(path) ? proof.modules?.get(path) : undefined;
      if (ran === undefined || !countsByFunctions(path)) end("input_changed", path);
      else {
        const found = comparison.cause(path, ran, loaded);
        if (found !== null) end(found.reason, found.detail);
      }
    }
  }
  for (const [path, kind] of proof.listings)
    for (const source of sourcesOf(path, outputs)) {
      touched.add(partOf(source));
      const found = trees.listingChange(source, kind === "recursive");
      if (found !== null) end("listing_changed", found);
    }
  for (const path of proof.trees.flatMap((tree) => sourcesOf(tree, outputs))) {
    touched.add(partOf(path));
    const found = trees.changedBelow(path);
    if (found !== null) end("tree_changed", found);
  }
  for (const path of proof.absent) if (trees.appeared(path)) end("absent_path_appeared", path);
  for (const name of loaded.packages)
    if (trees.packageChanged(name)) end("dependency_changed", name);
  for (const part of touched) {
    const manifest = `${part}/package.json`;
    if (
      trees.isChanged(manifest) &&
      shapeOf(trees.textBefore(manifest)) !== shapeOf(trees.textAfter(manifest))
    )
      end("manifest_changed", manifest);
  }
  for (const unseen of proof.uncacheableReasons.filter((reason) => UNSEEN.has(reason))) {
    // Git shows every change of the repository; what else is hidden is near what the test used.
    const near = trees.changed.find(
      (path) => unseen === CI_TEST_UNCACHEABLE.gitInRepository || touched.has(partOf(path)),
    );
    if (near !== undefined) end("unseen_input", `${unseen}: ${near}`);
  }
  return [...causes].map(([reason, detail]) => ({ reason, detail }));
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { release } from "node:os";
import { relative, resolve } from "node:path";

import { parse } from "yaml";

import { CI_SHARD_PLACEMENT_ENVIRONMENT } from "./test-user-state.mjs";

/**
 * The toolchain digest G (ADR-0565): everything outside a test file's recorded closure that can
 * still change its result. A future reuse key is the recorded closure plus G, so any change here
 * invalidates every file at once. The CLI package version is left out, as in the test digest of
 * ADR-0522, because release preparation changes it without changing behavior under test.
 * Components hold digests and versions only, never an environment value.
 */
const sha256 = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const VERSIONED_MANIFEST = "apps/cli/package.json";
const NATIVE_ARTIFACT_DIRECTORIES = [
  "packages/filesystem-durability/dist/native",
  "packages/cas/dist/native",
];
const workspaceManifest =
  /^(?:package\.json|pnpm-workspace\.yaml|(?:apps|packages)\/[^/]+\/package\.json)$/u;
// The Vitest configuration also loads its own setup modules beside it.
const testConfiguration =
  /(?:^|\/)(?:tsconfig[^/]*\.json|vitest\.config\.[cm]?[jt]s)$|^scripts\/quality\/lib\/test-[a-z-]+\.mjs$/u;
// The shadow predictor and its report read finished ledgers; they cannot change a test's result.
const planner =
  /^scripts\/quality\/(?:ci-vitest\.config\.mjs|lib\/ci-(?:test|proof)-(?!shadow-)[a-z-]+\.[cm]js)$/u;

/** Sorts object keys recursively so a reformatted workflow keeps its digest. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

async function digestFiles(repositoryRoot, paths, transform = (path, bytes) => bytes) {
  const entries = [];
  for (const path of [...paths].sort()) {
    const bytes = await readFile(resolve(repositoryRoot, path));
    entries.push(`${path}\t${sha256(transform(path, bytes))}`);
  }
  return sha256(entries.join("\n"));
}

async function filesBelow(root, directory) {
  let entries;
  try {
    entries = await readdir(resolve(root, directory), { withFileTypes: true, recursive: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, resolve(entry.parentPath, entry.name)).split("\\").join("/"));
}

/**
 * Variables whose value differs on every run or revision by construction, so a key that held them
 * could never match. The runner's step command files are the other such variables, and
 * `stepCommandFiles` finds those by where they point. Every other variable the tests see is part
 * of G, including the ref, the event and `NODE_OPTIONS`, so results are reused only within one
 * environment. A test that names one of these variables cannot be reused at all: the shadow
 * predictor finds the names in the file's recorded sources and in its dependencies
 * (`run_environment_read`).
 */
const RUN_UNIQUE_ENVIRONMENT = Object.freeze([
  // The run, its attempt and number, and the revision under test.
  "GITHUB_RUN_ID",
  "GITHUB_RUN_NUMBER",
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_SHA",
  "GITHUB_WORKFLOW_SHA",
  // The account that started this attempt: a bot that restarts a shard is not another toolchain.
  "GITHUB_TRIGGERING_ACTOR",
  // The machine that ran the job, and the job's orchestration identifier.
  "RUNNER_NAME",
  "RUNNER_TRACKING_ID",
  "ACTIONS_ORCHESTRATION_ID",
  // Set by systemd for the runner service: a random invocation identifier, the journal stream's
  // device and inode, the service's PID and its cgroup's memory pressure file.
  "INVOCATION_ID",
  "JOURNAL_STREAM",
  "SYSTEMD_EXEC_PID",
  "MEMORY_PRESSURE_WATCH",
]);

/** Where the Actions runner makes every step command file, below its temporary directory. */
const STEP_COMMAND_FILE_DIRECTORY = "_runner_file_commands";

/**
 * The variables that name a step command file, such as `GITHUB_OUTPUT`. The runner gives each
 * file a fresh identifier for every step, and a newer runner adds new files.
 */
function stepCommandFiles(environment) {
  const temporary = environment.RUNNER_TEMP;
  if (!temporary) return [];
  const directory = `${temporary}/${STEP_COMMAND_FILE_DIRECTORY}/`;
  return Object.keys(environment)
    .filter((name) => String(environment[name]).startsWith(directory))
    .sort();
}

/**
 * Every variable that G leaves out although a test can read it. `toolchains`: the components of
 * the ledgers whose files are judged; each names the step command files its shard had.
 */
export function ciTestRunUniqueEnvironment(toolchains = []) {
  return [
    ...new Set([
      ...RUN_UNIQUE_ENVIRONMENT,
      ...toolchains.flatMap((components) => components?.stepCommandFiles ?? []),
    ]),
  ];
}

// Names that may hold a credential; their values are never digested one by one.
const credentialName = /TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIAL|AUTH|KEY|COOKIE|SESSION/iu;

/**
 * A digest of every variable the tests see except the run-unique ones, and the names of the
 * variables it covers and of the step command files it leaves out. Values are never kept.
 */
function environmentComponents(environment) {
  const commandFiles = stepCommandFiles(environment);
  const excluded = new Set([
    ...RUN_UNIQUE_ENVIRONMENT,
    ...commandFiles,
    ...CI_SHARD_PLACEMENT_ENVIRONMENT,
  ]);
  const names = Object.keys(environment)
    .filter((name) => !excluded.has(name))
    .sort();
  return {
    environment: sha256(JSON.stringify(names.map((name) => [name, String(environment[name])]))),
    environmentNames: names,
    stepCommandFiles: commandFiles,
  };
}

/**
 * Observations that are not part of G (ADR-0565): what a reader needs to find why G differs
 * between shards, without deciding reuse. Each variable's value appears only as its SHA-256, and a
 * variable whose name may hold a credential appears only as `withheld`. The kernel release is kept
 * because hosted runners of one image release run on different clouds.
 */
export function observeCiTestToolchain(environment = process.env) {
  return {
    kernel: release(),
    environmentValues: Object.fromEntries(
      Object.keys(environment)
        .sort()
        .map((name) => [
          name,
          credentialName.test(name) ? "withheld" : sha256(String(environment[name])),
        ]),
    ),
  };
}

/** Versions come from the running Node, the pnpm user agent and the Git on `PATH`. */
function runtimeVersions(environment) {
  const pnpm = /\bpnpm\/(\S+)/u.exec(environment.npm_config_user_agent ?? "")?.[1] ?? "unknown";
  let git = "unavailable";
  try {
    git = execFileSync("git", ["--version"], { encoding: "utf8" }).trim();
  } catch {
    // An absent Git is itself part of the toolchain.
  }
  return `node ${process.version}; pnpm ${pnpm}; ${git}`;
}

/**
 * `tracked`: Git-tracked repository paths. `setupFiles`: repository-relative Vitest setup and
 * global setup files. Returns `{ digest, components }`; components hold digests and versions only.
 */
export async function computeCiTestToolchainDigest({
  repositoryRoot,
  tracked,
  setupFiles,
  environment = process.env,
}) {
  const trackedPaths = [...tracked];
  const workflow = parse(
    await readFile(resolve(repositoryRoot, ".github/workflows/code-quality.yml"), "utf8"),
  );
  const nativeArtifacts = [];
  for (const directory of NATIVE_ARTIFACT_DIRECTORIES)
    nativeArtifacts.push(...(await filesBelow(repositoryRoot, directory)));
  const components = {
    lockfile: await digestFiles(repositoryRoot, ["pnpm-lock.yaml"]),
    workspaceManifests: await digestFiles(
      repositoryRoot,
      trackedPaths.filter((path) => workspaceManifest.test(path)),
      (path, bytes) => {
        if (path !== VERSIONED_MANIFEST) return bytes;
        const { version: _version, ...manifest } = JSON.parse(bytes.toString("utf8"));
        return JSON.stringify(manifest);
      },
    ),
    testConfiguration: await digestFiles(
      repositoryRoot,
      trackedPaths.filter((path) => testConfiguration.test(path)),
    ),
    setupFiles: await digestFiles(repositoryRoot, setupFiles),
    testJob: sha256(JSON.stringify(canonical(workflow?.jobs?.test ?? null))),
    recorderAndPlanner: await digestFiles(
      repositoryRoot,
      trackedPaths.filter((path) => planner.test(path)),
    ),
    nativeArtifacts:
      nativeArtifacts.length === 0 ? "absent" : await digestFiles(repositoryRoot, nativeArtifacts),
    ...environmentComponents(environment),
    runtime: runtimeVersions(environment),
    platform: `${environment.ImageOS ?? process.platform} ${environment.ImageVersion ?? release()} ${process.arch}`,
  };
  return { digest: sha256(JSON.stringify(canonical(components))), components };
}

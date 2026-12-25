// Installs a released ADE on this Mac (fleet release deployment, "The ADE app on this Mac";
// pli_770246de). It builds the `ade-v` tag in a clean worktree, runs the real-app check there,
// bundles and signs that same tree, and only then replaces `/Applications/Lervo.app` by rename. The
// replaced app and an install record naming the tag's commit stay in the release directory; the apps
// that earlier installs replaced are removed.
//
//   pnpm --filter @lervo/ade install:app ade-v0.26.2
//
// The whole install holds the shared build cache's lock, so the bundle it copies is the one it
// built from the tag, and no other worktree's build replaces it between the check and the copy.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { installApp, stopMessage } from "./install-steps.mjs";
import { rerunHolding } from "./target-lock.mjs";

const here = import.meta.dirname;
const gitPath = (...args) =>
  execFileSync("git", ["rev-parse", "--path-format=absolute", ...args], {
    cwd: here,
    encoding: "utf8",
  }).trim();

// The clean worktree is a linked worktree of this checkout, so it builds into the checkout's shared
// cache (`shared-target.mjs`) unless `CARGO_TARGET_DIR` names another.
const target =
  process.env.CARGO_TARGET_DIR || join(gitPath("--git-common-dir"), "lervo-cargo-target", "ade");
const held = rerunHolding(
  fileURLToPath(import.meta.url),
  process.argv.slice(2),
  process.env,
  target,
);
if (held !== null) process.exit(held);

const [tag] = process.argv.slice(2);
if (process.platform !== "darwin") {
  process.stderr.write("ade_install_not_macos: the ADE installs into /Applications on a Mac.\n");
  process.exit(1);
}

/** SHA-256 of each executable in the app, by name, for the install record. */
function hashes(app) {
  const executables = join(app, "Contents/MacOS");
  return Object.fromEntries(
    readdirSync(executables).map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(join(executables, name)))
        .digest("hex"),
    ]),
  );
}

/** The scratch directory that holds the clean worktree, removed when the install ends. */
let scratch;

const effects = {
  run(command, args, { cwd, env }) {
    process.stderr.write(`$ ${[command, ...args].join(" ")}\n`);
    const run = spawnSync(command, args, {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 << 20,
    });
    if (run.stdout) process.stderr.write(run.stdout);
    return { status: run.status ?? 1, stdout: run.stdout ?? "" };
  },
  temporaryDirectory() {
    scratch = mkdtempSync(join(tmpdir(), "lervo-ade-install-"));
    return join(scratch, "tree");
  },
  exists: existsSync,
  // A release directory's files; a plain file has none.
  list: (path) => (statSync(path).isDirectory() ? readdirSync(path) : []),
  mkdir: (path) => mkdirSync(path, { recursive: true }),
  rename: renameSync,
  remove: (path) => rmSync(path, { force: true, recursive: true }),
  writeFile: (path, text) => writeFileSync(path, text),
  hashes,
  now: () => new Date(),
};

try {
  const record = installApp(
    tag ?? "",
    {
      root: gitPath("--show-toplevel"),
      target,
      applications: "/Applications",
      releases: join(homedir(), "Library/Application Support/Lervo/releases"),
    },
    effects,
  );
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
  for (const { path, reason } of record.earlierReplaced.failed)
    process.stderr.write(`ade_install_replaced_kept: ${path} could not be removed: ${reason}\n`);
  process.stdout.write(
    "Installed. A Lervo window that is open keeps its build until it restarts; its sidebar offers Restart.\n",
  );
} catch (error) {
  process.stderr.write(stopMessage(error, tag));
  process.exitCode = 1;
} finally {
  if (scratch !== undefined) rmSync(scratch, { force: true, recursive: true });
}

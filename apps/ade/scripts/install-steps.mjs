// The order in which an ADE release reaches `/Applications/Lervo.app` (fleet release deployment,
// "The ADE app on this Mac"; pli_770246de). ADE 0.26.2 was first installed from a bundle built by
// hand in a development worktree: its interface was not the tag's build, and no real-app check ran.
// Installing now builds only an `ade-v` tag, in a clean worktree at its commit, and replaces the
// installed app only after the real-app check passed there and the bundle is signed and carries
// the tag's version. Every effect goes through `effects`, so a test can show which ones never run.

/** Why an install stopped. Each code names the step that refused, before or after the app moved. */
export class InstallRefused extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}

/** The ADE version an `ade-v<version>` tag names, or a refusal for any other ref. */
export function versionOf(tag) {
  const version = /^ade-v(\d+\.\d+\.\d+)$/u.exec(tag)?.[1];
  if (version === undefined)
    throw new InstallRefused("ade_install_tag_invalid", `${tag} is not an ade-v<version> tag`);
  return version;
}

/** A stamp for file names, such as 20261208T0215Z, from `date`. */
export const stampOf = (date) =>
  date
    .toISOString()
    .replace(/:\d\d\.\d+Z$/u, "Z")
    .replace(/[-:]/gu, "");

/** The last `count` lines of `text`, to name why a step failed without its whole log. */
const tail = (text, count = 8) => (text ?? "").trimEnd().split("\n").slice(-count).join("\n");

/**
 * Installs the ADE at `tag` and answers the install record. `paths` gives the checkout (`root`),
 * the shared build cache (`target`), `/Applications` (`applications`), and the release directory
 * (`releases`). `effects.run(command, args, { cwd, env })` answers `{ status, stdout }`; the rest
 * create, rename, write, and hash files. The clean worktree is removed however the install ends.
 */
export function installApp(tag, paths, effects) {
  const version = versionOf(tag);
  const git = (cwd, ...args) => effects.run("git", args, { cwd });
  const fetched = git(
    paths.root,
    "fetch",
    "--quiet",
    "origin",
    `refs/tags/${tag}:refs/tags/${tag}`,
  );
  if (fetched.status !== 0)
    throw new InstallRefused(
      "ade_install_tag_unknown",
      `origin has no ${tag} that matches the local tag`,
    );
  const commit = git(paths.root, "rev-parse", "--verify", `${tag}^{commit}`).stdout.trim();
  if (!/^[0-9a-f]{40}$/u.test(commit))
    throw new InstallRefused("ade_install_tag_unknown", `${tag} names no commit`);

  const tree = effects.temporaryDirectory();
  if (git(paths.root, "worktree", "add", "--detach", tree, commit).status !== 0)
    throw new InstallRefused("ade_install_worktree_failed", `no clean worktree at ${commit}`);
  try {
    return installFrom(tree, { tag, version, commit }, paths, effects);
  } finally {
    git(paths.root, "worktree", "remove", "--force", tree);
  }
}

/** Builds, checks, and installs from the clean worktree `tree` at `release.commit`. */
function installFrom(tree, release, paths, effects) {
  const ade = `${tree}/apps/ade`;
  const step = (code, command, args, options = {}) => {
    const run = effects.run(command, args, { cwd: options.cwd ?? tree, env: options.env });
    if (run.status !== 0) throw new InstallRefused(code, tail(run.stdout) || `${command} failed`);
    return run.stdout;
  };
  const clean = (when) => {
    const head = step("ade_install_tree_changed", "git", ["rev-parse", "HEAD"]).trim();
    const changed = step("ade_install_tree_changed", "git", ["status", "--porcelain"]).trim();
    if (head !== release.commit || changed !== "")
      throw new InstallRefused(
        "ade_install_tree_changed",
        `${when}, the worktree is not ${release.commit} as tagged: ${changed || head}`,
      );
  };

  clean("before building");
  step("ade_install_dependencies_failed", "pnpm", [
    "install",
    "--frozen-lockfile",
    "--prefer-offline",
  ]);
  const gate = step("ade_install_gate_failed", process.execPath, ["scripts/check-real-app.mjs"], {
    cwd: ade,
  });
  step(
    "ade_install_bundle_failed",
    process.execPath,
    ["scripts/bundle-app.mjs", "--bundles", "app"],
    {
      cwd: ade,
      env: { LERVO_ADE_REQUIRE_SIGNING: "1" },
    },
  );
  clean("after building");

  const built = `${paths.target}/release/bundle/macos/Lervo.app`;
  step("ade_install_signature_invalid", "codesign", ["--verify", "--deep", "--strict", built]);
  const plist = `${built}/Contents/Info.plist`;
  const shown = step("ade_install_version_mismatch", "/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleShortVersionString",
    plist,
  ]).trim();
  if (shown !== release.version)
    throw new InstallRefused(
      "ade_install_version_mismatch",
      `the bundle says ${shown}, the tag ${release.version}`,
    );

  // Copy beside the installed app first, so the swap is two renames on one volume and a running
  // window keeps reading the files it opened.
  const stamp = stampOf(effects.now());
  const installed = `${paths.applications}/Lervo.app`;
  const staged = `${paths.applications}/.Lervo.app.installing-${stamp}`;
  step("ade_install_copy_failed", "ditto", [built, staged]);
  step("ade_install_signature_invalid", "codesign", ["--verify", "--deep", "--strict", staged]);
  const hashes = effects.hashes(staged);

  const directory = `${paths.releases}/ade-${release.version}`;
  effects.mkdir(directory);
  const set = `${paths.applications}/.Lervo.app.replaced-${stamp}`;
  const replacing = effects.exists(installed);
  if (replacing) effects.rename(installed, set);
  try {
    effects.rename(staged, installed);
  } catch (error) {
    if (replacing) effects.rename(set, installed);
    throw new InstallRefused("ade_install_swap_failed", error.message);
  }
  const replaced = replacing ? `${directory}/replaced-Lervo.app-${stamp}` : null;
  if (replaced !== null) step("ade_install_keep_failed", "mv", [set, replaced]);

  const record = {
    tag: release.tag,
    version: release.version,
    commit: release.commit,
    installedAt: effects.now().toISOString(),
    app: installed,
    replaced,
    gate: gate.trimEnd().split("\n").slice(-4),
    hashes,
  };
  effects.writeFile(`${directory}/installed-${stamp}.json`, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

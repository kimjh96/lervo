// The order in which an ADE release reaches `/Applications/Lervo.app` (fleet release deployment,
// "The ADE app on this Mac"; pli_770246de). ADE 0.26.2 was first installed from a bundle built by
// hand in a development worktree: its interface was not the tag's build, and no real-app check ran.
// Installing now builds only an `ade-v` tag, in a clean worktree at its commit, and replaces the
// installed app only after the real-app check passed there and the bundle is signed and carries
// the tag's version. Every effect goes through `effects`, so a test can show which ones never run.

/**
 * Why an install stopped, and what `/Applications/Lervo.app` is then (`app`): `unchanged` when
 * the old app is still in place, `new` when the tag's build replaced it, and `missing` when the
 * swap and the way back both failed. The command says exactly that, never more (pli_86067955).
 */
export class InstallRefused extends Error {
  constructor(code, detail, app = "unchanged") {
    super(`${code}: ${detail}`);
    this.code = code;
    this.app = app;
  }
}

/** What `/Applications/Lervo.app` is after a stopped install, by the refusal's `app`. */
const OUTCOMES = {
  unchanged: () => "/Applications/Lervo.app is unchanged.",
  new: (tag) => `/Applications/Lervo.app is the ${tag} build.`,
  missing: () => "/Applications/Lervo.app is missing: move the old app named above back to it.",
  unknown: () => "The install stopped on an unexpected error: check /Applications/Lervo.app.",
};

/**
 * What a stopped install of `tag` prints: why it stopped, then what `/Applications/Lervo.app` is
 * now. Only a refusal knows the app; any other error says to check it, never that it is unchanged.
 */
export function stopMessage(error, tag) {
  const refused = error instanceof InstallRefused;
  const why = refused ? error.message : (error?.stack ?? String(error));
  return `${why}\n${OUTCOMES[refused ? error.app : "unknown"](tag)}\n`;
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
 * list, create, rename, remove, write, and hash files. The clean worktree is removed however the install ends.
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

  // Copy beside the installed app first, so the swap is renames on one volume and a running window
  // keeps reading the files it opened. Until the swap, any failure removes the copy.
  const stamp = stampOf(effects.now());
  const installed = `${paths.applications}/Lervo.app`;
  const staged = `${paths.applications}/.Lervo.app.installing-${stamp}`;
  const directory = `${paths.releases}/ade-${release.version}`;
  let hashes;
  let replaced;
  try {
    step("ade_install_copy_failed", "ditto", [built, staged]);
    step("ade_install_signature_invalid", "codesign", ["--verify", "--deep", "--strict", staged]);
    hashes = effects.hashes(staged);
    effects.mkdir(directory);
    replaced = swap(installed, staged, `${directory}/${REPLACED}${stamp}`, effects);
  } catch (error) {
    effects.remove(staged);
    throw error;
  }

  const record = {
    tag: release.tag,
    version: release.version,
    commit: release.commit,
    installedAt: effects.now().toISOString(),
    app: installed,
    replaced,
    earlierReplaced: removeEarlierReplaced(paths.releases, replaced, effects),
    gate: gate.trimEnd().split("\n").slice(-4),
    hashes,
  };
  try {
    effects.writeFile(
      `${directory}/installed-${stamp}.json`,
      `${JSON.stringify(record, null, 2)}\n`,
    );
  } catch (error) {
    throw new InstallRefused(
      "ade_install_record_failed",
      `${release.tag} is installed, but its record was not written: ${error.message}`,
      "new",
    );
  }
  return record;
}

/** What a replaced app is called in its release directory, before its stamp. */
const REPLACED = "replaced-Lervo.app-";

/**
 * Removes every replaced app in the release directories but the newest, which is the way back: each
 * install left one of about 19 MB, and 24 had piled up (pli_f4c19a7b). `newest` is the app this
 * install replaced, or null when it replaced none and the last stamp is the newest. Answers what
 * was removed and what could not be, with why: the new app is in place, so neither stops the install.
 */
function removeEarlierReplaced(releases, newest, effects) {
  const removed = [];
  const failed = [];
  const attempt = (path, act) => {
    try {
      act();
    } catch (error) {
      failed.push({ path, reason: error.message });
    }
  };
  attempt(releases, () => {
    const stampIn = (path) => path.slice(path.lastIndexOf(REPLACED));
    const kept = effects
      .list(releases)
      .filter((name) => name.startsWith("ade-"))
      .flatMap((name) => effects.list(`${releases}/${name}`).map((app) => `${name}/${app}`))
      .filter((path) => path.split("/")[1].startsWith(REPLACED))
      .sort((one, other) => (stampIn(one) < stampIn(other) ? -1 : 1))
      .map((path) => `${releases}/${path}`);
    for (const path of kept)
      if (path !== (newest ?? kept.at(-1)))
        attempt(path, () => {
          effects.remove(path);
          removed.push(path);
        });
  });
  return { removed, failed };
}

/**
 * Puts `staged` in place of `installed` and answers where the replaced app went, or null when no
 * app was there. The old app moves straight into the release directory first, so nothing can fail
 * after the new app took its place; a release directory on another volume refuses before that.
 */
function swap(installed, staged, kept, effects) {
  if (!effects.exists(installed)) {
    rename("ade_install_swap_failed", staged, installed, effects);
    return null;
  }
  rename("ade_install_keep_failed", installed, kept, effects);
  try {
    effects.rename(staged, installed);
  } catch (error) {
    try {
      effects.rename(kept, installed);
    } catch (back) {
      throw new InstallRefused(
        "ade_install_restore_failed",
        `${error.message}; moving the old app back failed too (${back.message}), so it is at ${kept}`,
        "missing",
      );
    }
    throw new InstallRefused("ade_install_swap_failed", error.message);
  }
  return kept;
}

/** Renames `from` to `to`, or refuses with `code` while `/Applications/Lervo.app` is unchanged. */
function rename(code, from, to, effects) {
  try {
    effects.rename(from, to);
  } catch (error) {
    throw new InstallRefused(code, `${from} could not move to ${to}: ${error.message}`);
  }
}

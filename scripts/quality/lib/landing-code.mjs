// Whose code decides a landing (ADR-1080). Every requester drives the one queue from its own checkout,
// which may be older than `main`, so the code is read from `main` itself, again before each step. It is
// unpacked beside the repository, never into the checkout, and imports only Node's own modules.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { MAIN_BRANCH } from "./ci-main-moved.mjs";
import { PULL_REQUEST_TEMPLATE } from "./landing-pull-request.mjs";

const LIBRARY = "scripts/quality/lib";
/** What a landing reads: its code, and the template its pull request fills in. */
const LANDING_PATHS = [LIBRARY, PULL_REQUEST_TEMPLATE];
/** The module of `main` that answers `landingDriver`. */
export const DRIVER_MODULE = `${LIBRARY}/landing-driver.mjs`;

/** `main`'s landing code cannot run now; `notice` names the outcome that tells the requester. */
export class LandingCodeError extends Error {
  constructor(message, notice = "codeUnread") {
    super(message);
    this.notice = notice;
  }
}

/**
 * The landing code of `main` at `remote`, read with the `git` port of a checkout. `load` answers the
 * driver module of `main` as it is now, and `remove` deletes what was unpacked.
 */
export function mainLandingCode({ git, log, remote = "origin", temporary = tmpdir() }) {
  const run = (...args) => {
    const { status, stdout, stderr } = git(args);
    if (status !== 0) throw new LandingCodeError(`git ${args[0]}: ${stderr.trim()}`);
    return stdout.trim();
  };
  const folders = [];
  let current;

  function mainCommit() {
    const [commit] = run("ls-remote", remote, `refs/heads/${MAIN_BRANCH}`).split(/\s/u);
    if (!commit) throw new LandingCodeError(`${remote} has no ${MAIN_BRANCH}`);
    // Other drivers fetch in the same repository, so this writes no ref and no FETCH_HEAD.
    if (git(["cat-file", "-e", `${commit}^{commit}`]).status !== 0)
      run("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", remote, commit);
    return commit;
  }

  function unpack(commit, target) {
    const archive = join(target, "code.tar");
    run("archive", `--output=${archive}`, commit, ...LANDING_PATHS);
    const { status, stderr } = spawnSync("tar", ["-xf", archive, "-C", target], {
      encoding: "utf8",
    });
    if (status !== 0) throw new LandingCodeError(`tar: ${stderr}`);
    rmSync(archive);
  }

  return {
    async load() {
      const commit = mainCommit();
      const objects = run("rev-parse", ...LANDING_PATHS.map((path) => `${commit}:${path}`));
      if (current?.objects === objects) return current.module;
      try {
        // A new folder each time, so an attempt that fails leaves nothing in the way of the next.
        const target = mkdtempSync(join(temporary, "lervo-landing-"));
        folders.push(target);
        unpack(commit, target);
        const module = await import(pathToFileURL(join(target, DRIVER_MODULE)).href);
        current = { objects, module };
      } catch (error) {
        if (error instanceof LandingCodeError) throw error;
        throw new LandingCodeError(`${DRIVER_MODULE} of ${commit}: ${error.message}`);
      }
      log(`landing_code ${MAIN_BRANCH} ${commit}`);
      return current.module;
    },
    remove() {
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    },
  };
}

/**
 * Answers the driver of `main` as it is now, made once for each version of `code`. Making one asks
 * `gh` for the repository and the login, which can fail for a moment as reading the code can.
 */
export function mainLandingDriver({ code, checkout, log }) {
  let made;
  return async () => {
    const module = await code.load();
    if (made?.module === module) return made.driver;
    try {
      made = { module, driver: module.landingDriver({ checkout, log }) };
    } catch (error) {
      throw new LandingCodeError(
        error.message.trim().replaceAll(/\s*\n\s*/gu, " "),
        "driverUnready",
      );
    }
    return made.driver;
  };
}

import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Points `name` at a private directory made below `parent`, never at one the environment brought:
 * an agent's session sets the Lervo state variables to the host's real state, and a test run there
 * registered its temporary repositories in the owner's registry (pli_2184372e). The directory made
 * for this test process is kept across its test files, so each process makes one.
 */
function isolate(parent, name, prefix) {
  const own = `LERVO_TEST_OWN_${name}`;
  if (process.env[own] !== undefined && process.env[name] === process.env[own]) return null;
  process.env[name] = mkdtempSync(resolve(parent, prefix));
  process.env[own] = process.env[name];
  return process.env[name];
}

/**
 * Lets a login shell in the new home find this Node.js. Background work asks a login shell for its
 * PATH, and a version manager adds `node` only in the developer's own startup files, which a
 * private home does not have. zsh reads the first file, the other POSIX shells the second.
 */
function writeLoginPath(home) {
  const directory = dirname(process.execPath).replaceAll("'", `'\\''`);
  for (const name of [".zprofile", ".profile"])
    writeFileSync(resolve(home, name), `export PATH='${directory}':"$PATH"\n`);
}

/**
 * Gives Git an identity in the new home. A test that commits otherwise needs the one the developer
 * or the CI job configured, which a private home does not have, and Git then refuses the commit
 * wherever it cannot make a name up from the host.
 */
function writeGitIdentity(home) {
  writeFileSync(
    resolve(home, ".gitconfig"),
    "[user]\n\tname = Lervo test\n\temail = test@lervo.invalid\n[init]\n\tdefaultBranch = main\n",
  );
}

const PNPM_FOLDERS = {
  darwin: { PNPM_HOME: "Library/pnpm", PNPM_CONFIG_CACHE_DIR: "Library/Caches/pnpm" },
  linux: { PNPM_HOME: ".local/share/pnpm", PNPM_CONFIG_CACHE_DIR: ".cache/pnpm" },
};

/** Where the tools this repository builds with are installed below a home, unless a variable says. */
const TOOL_FOLDERS = {
  RUSTUP_HOME: ".rustup",
  CARGO_HOME: ".cargo",
  ...PNPM_FOLDERS[process.platform],
};

/**
 * Leaves the build tools their folders of the developer's home. They hold the pnpm version
 * `packageManager` names, which the first pnpm of an empty home downloads again, and the Rust
 * toolchain, without which the `cargo` that rustup installs starts nothing.
 */
function keepBuildTools(developerHome) {
  for (const [name, folder] of Object.entries(TOOL_FOLDERS)) {
    const path = resolve(developerHome, folder);
    if (process.env[name] === undefined && existsSync(path)) process.env[name] = path;
  }
}

/**
 * Drops every Git variable the environment brought. Git gives its hooks the repository they run for
 * in `GIT_DIR`, and a test's own Git command follows it instead of its working directory: on
 * 2026-12-27 a run that inherited one committed its fixtures to the real `main` and rewrote the
 * settings its worktrees share (pli_3a9a4f26). A test that needs a Git variable sets its own.
 */
function forgetInheritedGit() {
  for (const name of Object.keys(process.env))
    if (name.startsWith("GIT_")) delete process.env[name];
}

/** Gives this test process private Lervo state below `parent`, and no agent's or Git's context. */
export function isolateTestUserState(parent) {
  // ADR-0470: every test process reads and writes a private user state directory, so no test can
  // touch the developer's host repository registry, continuity policy, host resident status, or
  // user services. A test that needs another directory stubs its own.
  isolate(parent, "LERVO_USER_STATE_DIRECTORY", "user-state-");
  // Whatever else a test keeps under the home directory, a presence socket whose state path is too
  // long for one (ADR-0602) among it, stays in the run too. The name is short because that socket's
  // own path has a hundred bytes. Windows names the home by another variable and needs no socket.
  const developerHome = process.env.HOME;
  const home = isolate(parent, "HOME", "h-");
  if (home !== null) {
    writeLoginPath(home);
    writeGitIdentity(home);
    if (developerHome !== undefined) keepBuildTools(developerHome);
  }
  // User capability discovery (ADR-0565) otherwise probes `~/.lervo/capabilities/packages`, so a
  // developer's installed capabilities could change results and the CI ledger records host state.
  isolate(parent, "LERVO_USER_CAPABILITY_ROOT", "user-capabilities-");
  // The host's check slots (ADR-0793): a test that runs a verification suite takes a slot. In the
  // host's line it would wait behind every agent's checks, and the vitest run that started it may
  // already hold one of them.
  isolate(parent, "LERVO_CHECK_SLOT_DIRECTORY", "check-slots-");
  // A hosted agent's session names its agent and conversation in the environment. A test run there
  // would act as that agent in its own fixture, which does not know it: hiring in a new repository
  // then failed only in an agent's session, never in CI. A test that needs an identity sets its own.
  delete process.env.LERVO_AGENT_ID;
  delete process.env.LERVO_CONVERSATION_ID;
  delete process.env.LERVO_SESSION_LABEL;
  // A pull request's shard runs with the units its plan selected (ADR-0725). A test that loads the
  // CI configuration itself must see the configuration as written, not that shard's selection.
  delete process.env.LERVO_CI_TEST_UNITS;
  // The same holds for the profile the plan handed the shard (ADR-0779): a test of the sequencer
  // places by the committed profile.
  delete process.env.LERVO_CI_TEST_PROFILE;
  forgetInheritedGit();
}

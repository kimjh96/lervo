import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
 * Gives a new repository the folders Git's own template has, `hooks` and `info` with its `exclude`,
 * and none of its sample hooks and texts. Git copies those 16 files into every repository a test
 * makes, and macOS keeps each new file in its file event service (pli_9e094cf1).
 */
function writeGitTemplate(home) {
  const template = resolve(home, "git-template");
  mkdirSync(resolve(template, "hooks"), { recursive: true });
  mkdirSync(resolve(template, "info"));
  writeFileSync(resolve(template, "info/exclude"), "");
  return template;
}

/**
 * Gives Git its settings in the new home. A test that commits otherwise needs the identity the
 * developer or the CI job configured, which a private home does not have, and Git then refuses the
 * commit wherever it cannot make a name up from the host.
 */
function writeGitSettings(home) {
  const init = `[init]\n\tdefaultBranch = main\n\ttemplateDir = "${writeGitTemplate(home)}"\n`;
  writeFileSync(
    resolve(home, ".gitconfig"),
    `[user]\n\tname = Lervo test\n\temail = test@lervo.invalid\n${init}`,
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

/** Says that the folders were looked for, those that are not there among them. */
const TOOL_FOLDERS_NAMED = "LERVO_TEST_OWN_TOOL_FOLDERS";

/**
 * Leaves the build tools their folders of the developer's home. They hold the pnpm version
 * `packageManager` names, which the first pnpm of an empty home downloads again, and the Rust
 * toolchain, without which the `cargo` that rustup installs starts nothing. A CI shard calls this
 * once, before its workers start: they then inherit the names, which are part of the toolchain
 * digest, and no test process reads the host for them (ADR-1031).
 */
export function nameBuildToolFolders(developerHome = process.env.HOME) {
  if (developerHome === undefined || process.env[TOOL_FOLDERS_NAMED] !== undefined) return;
  for (const [name, folder] of Object.entries(TOOL_FOLDERS)) {
    const path = resolve(developerHome, folder);
    if (process.env[name] === undefined && existsSync(path)) process.env[name] = path;
  }
  process.env[TOOL_FOLDERS_NAMED] = "1";
}

/**
 * What a shard is handed to choose and place its test files: the units the plan selected (ADR-0725),
 * the duration profile (ADR-0779), and the choice by proofs (ADR-1211). Only the shard's own Vitest
 * process reads them. No test sees them, so they are no part of the toolchain digest either.
 */
export const CI_SHARD_PLACEMENT_ENVIRONMENT = Object.freeze([
  "LERVO_CI_TEST_UNITS",
  "LERVO_CI_TEST_PROFILE",
  "LERVO_CI_TEST_CHOICE",
]);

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
    writeGitSettings(home);
    nameBuildToolFolders(developerHome);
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
  // A test that loads the CI configuration itself must see the configuration as written, not its
  // shard's selection, and a test of the sequencer places by the committed profile.
  for (const name of CI_SHARD_PLACEMENT_ENVIRONMENT) delete process.env[name];
  forgetInheritedGit();
}

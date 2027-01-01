import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, expect, it } from "vitest";

import { CI_TEST_CHOICE } from "../lib/ci-test-proven-files.mjs";

const setup = pathToFileURL(resolve(import.meta.dirname, "../lib/test-user-state.mjs"));
const run = mkdtempSync(resolve(tmpdir(), "lervo-isolation-"));
afterAll(() => rmSync(run, { recursive: true, force: true }));
const NAMES = [
  "HOME",
  "LERVO_AGENT_ID",
  "LERVO_CONVERSATION_ID",
  "LERVO_SESSION_LABEL",
  "LERVO_USER_STATE_DIRECTORY",
  "LERVO_USER_CAPABILITY_ROOT",
  "LERVO_CI_TEST_PROFILE",
  CI_TEST_CHOICE,
  "PNPM_HOME",
  "PNPM_CONFIG_CACHE_DIR",
  "RUSTUP_HOME",
  "CARGO_HOME",
];

/** This process's environment without the setup's own markers, plus what a session brings. */
function sessionEnvironment(environment) {
  const base = { ...process.env };
  for (const name of Object.keys(base)) if (name.startsWith("LERVO_TEST_OWN_")) delete base[name];
  return { ...base, ...environment };
}

/** What the setup leaves of `NAMES` in a process that started with `environment`. */
function afterSetup(environment) {
  const script = `(await import(process.argv[1])).isolateTestUserState(process.argv[2]); console.log(JSON.stringify(${JSON.stringify(
    NAMES,
  )}.map((name) => process.env[name] ?? null)));`;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script, setup.href, run],
    { encoding: "utf8", env: sessionEnvironment(environment) },
  );
  return Object.fromEntries(NAMES.map((name, index) => [name, JSON.parse(output)[index]]));
}

// What an agent's session brings: its identity, and the host's real Lervo state.
const SESSION = {
  LERVO_AGENT_ID: "agt_session",
  LERVO_CONVERSATION_ID: "wsp_session",
  LERVO_SESSION_LABEL: "Juno",
  LERVO_USER_STATE_DIRECTORY: "/Users/owner/Library/Application Support/Lervo",
  LERVO_USER_CAPABILITY_ROOT: "/Users/owner/.lervo/capabilities",
};

// What a CI shard brings: the measured profile its plan handed it (ADR-0779), and the choice that says
// which files it leaves out (ADR-1211).
const SHARD = {
  LERVO_CI_TEST_PROFILE: '{"schemaVersion":2,"defaultWeight":700,"weights":{}}',
  [CI_TEST_CHOICE]: "/runner/temp/choice.json",
};

it("runs tests as no agent, even from an agent's own session", () => {
  const left = afterSetup(SESSION);
  expect([left.LERVO_AGENT_ID, left.LERVO_CONVERSATION_ID, left.LERVO_SESSION_LABEL]).toEqual([
    null,
    null,
    null,
  ]);
});

it("never uses the session's real Lervo state, so no test writes the owner's registry", () => {
  const left = afterSetup(SESSION);
  expect(left.LERVO_USER_STATE_DIRECTORY).toMatch(new RegExp(`^${run}/user-state-[^/]+$`, "u"));
  expect(left.LERVO_USER_CAPABILITY_ROOT).toMatch(
    new RegExp(`^${run}/user-capabilities-[^/]+$`, "u"),
  );
});

it("never uses the developer's home, so no test writes an installed Lervo's files there", () => {
  expect(afterSetup({ HOME: "/Users/owner" }).HOME).toMatch(new RegExp(`^${run}/h-[^/]+$`, "u"));
});

it("lets a login shell in the private home find this Node.js, as the developer's own does", () => {
  const { HOME } = afterSetup({ HOME: "/Users/owner" });
  const found = execFileSync("/bin/sh", ["-lc", "command -v node"], {
    encoding: "utf8",
    env: { HOME, PATH: "/usr/bin:/bin" },
  });
  expect(found.trim()).toBe(resolve(dirname(process.execPath), "node"));
});

it("lets a test commit in the private home, as CI's configured home does", () => {
  const { HOME } = afterSetup({ HOME: "/Users/owner" });
  const repository = resolve(run, "commits");
  // Git refuses here to make an identity up, as it does on a CI host.
  const env = {
    HOME,
    PATH: process.env.PATH,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_VALUE_0: "true",
  };
  execFileSync("git", ["init", "--quiet", repository], { env });
  execFileSync("git", ["-C", repository, "commit", "--quiet", "--allow-empty", "-m", "a"], { env });
  const branch = execFileSync("git", ["-C", repository, "branch", "--show-current"], {
    encoding: "utf8",
    env,
  });
  expect(branch.trim()).toBe("main");
});

it("keeps a test's own repository apart from one a Git hook handed the run", () => {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const [real, fixture] = [resolve(run, "real"), resolve(run, "fixture")];
  for (const path of [real, fixture]) git("init", "--quiet", path);
  git("-C", real, "commit", "--quiet", "--allow-empty", "-m", "real");
  const state = () => [
    git("-C", real, "for-each-ref"),
    // A commit that is reset afterwards leaves every ref as it was, and only this tells of it.
    git("-C", real, "reflog", "--all"),
    readFileSync(resolve(real, ".git/config"), "utf8"),
  ];
  const before = state();
  const script = `(await import(process.argv[1])).isolateTestUserState(process.argv[2]);
    const { execFileSync } = await import("node:child_process");
    for (const args of [["config", "user.name", "Fixture"], ["commit", "--quiet", "--allow-empty", "-m", "fixture"], ["tag", "v1"]])
      execFileSync("git", args, { cwd: process.argv[3] });`;
  execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script, setup.href, run, fixture],
    {
      env: sessionEnvironment({
        GIT_DIR: resolve(real, ".git"),
        GIT_WORK_TREE: real,
        GIT_INDEX_FILE: resolve(real, ".git/index"),
      }),
    },
  );
  expect(state()).toEqual(before);
  expect(git("-C", fixture, "log", "--format=%an %s", "v1")).toBe("Fixture fixture\n");
});

it.runIf(process.platform === "darwin" || process.platform === "linux")(
  "leaves pnpm the folders it already has, so no test downloads pnpm again",
  () => {
    const home = resolve(run, "developer");
    const [own, cache] =
      process.platform === "darwin"
        ? ["Library/pnpm", "Library/Caches/pnpm"]
        : [".local/share/pnpm", ".cache/pnpm"];
    mkdirSync(resolve(home, own), { recursive: true });
    const unset = { HOME: home, PNPM_HOME: undefined, PNPM_CONFIG_CACHE_DIR: undefined };
    // The cache folder is not there yet, so pnpm makes its own in the private home.
    expect(afterSetup(unset)).toMatchObject({
      PNPM_HOME: resolve(home, own),
      PNPM_CONFIG_CACHE_DIR: null,
    });
    mkdirSync(resolve(home, cache), { recursive: true });
    expect(afterSetup(unset).PNPM_CONFIG_CACHE_DIR).toBe(resolve(home, cache));
    expect(afterSetup({ ...unset, PNPM_HOME: "/opt/pnpm" }).PNPM_HOME).toBe("/opt/pnpm");
  },
);

it("leaves Rust the toolchain it already has, without which no test can build", () => {
  const home = resolve(run, "rust-developer");
  mkdirSync(resolve(home, ".rustup"), { recursive: true });
  const unset = { HOME: home, RUSTUP_HOME: undefined, CARGO_HOME: undefined };
  // A cargo that rustup did not install keeps nothing here, so it is left to its own default.
  expect(afterSetup(unset)).toMatchObject({
    RUSTUP_HOME: resolve(home, ".rustup"),
    CARGO_HOME: null,
  });
  expect(afterSetup({ ...unset, RUSTUP_HOME: "/opt/rustup" }).RUSTUP_HOME).toBe("/opt/rustup");
});

it("looks for the tool folders once, so a worker of a CI shard never reads the host for them", () => {
  const home = resolve(run, "shard-developer");
  mkdirSync(resolve(home, ".rustup"), { recursive: true });
  // The shard names the folders; `.cargo` appears only afterwards, as it could between two workers.
  const script = `const state = await import(process.argv[1]); const { mkdirSync } = await import("node:fs"); state.nameBuildToolFolders(); mkdirSync(process.env.HOME + "/.cargo"); state.isolateTestUserState(process.argv[2]); console.log(JSON.stringify([process.env.RUSTUP_HOME ?? null, process.env.CARGO_HOME ?? null]));`;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", script, setup.href, run],
    {
      encoding: "utf8",
      env: sessionEnvironment({ HOME: home, RUSTUP_HOME: undefined, CARGO_HOME: undefined }),
    },
  );
  expect(JSON.parse(output)).toEqual([resolve(home, ".rustup"), null]);
});

it("keeps the directory it made for every test file of one process", () => {
  const script = `(await import(process.argv[1] + "?first")).isolateTestUserState(process.argv[2]); const first = process.env.LERVO_USER_STATE_DIRECTORY; (await import(process.argv[1] + "?second")).isolateTestUserState(process.argv[2]); console.log(JSON.stringify([first, process.env.LERVO_USER_STATE_DIRECTORY]));`;
  const [first, second] = JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "--eval", script, setup.href, run], {
      encoding: "utf8",
      env: sessionEnvironment(SESSION),
    }),
  );
  expect(first).toMatch(new RegExp(`^${run}/user-state-[^/]+$`, "u"));
  expect(second).toBe(first);
});

it("places every file by the committed profile in a test, not by what a shard was handed", () => {
  expect(afterSetup(SHARD)).toMatchObject({ LERVO_CI_TEST_PROFILE: null, [CI_TEST_CHOICE]: null });
});

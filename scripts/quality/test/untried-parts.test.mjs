import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

import { afterEach, beforeEach, expect, it } from "vitest";

import { gitIn } from "../lib/changed-lines.mjs";
import { checkoutGit } from "../lib/ci-request-login.mjs";
import { readTrial } from "../lib/parts-request.mjs";
import { packPatch, readChange } from "../lib/repeat-tests-change.mjs";
import { RESULT_FILE } from "../lib/repeat-tests-contract.mjs";

const REPOSITORY = resolve(import.meta.dirname, "../../..");
const confines = process.platform === "darwin";

let place;
let root;
let temporary;
const write = async (path, text) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};
const AUTHOR = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
const commit = async () => {
  await gitIn(root)("add", "-A");
  await gitIn(root)(...AUTHOR, "commit", "-qm", "change");
};

/** A small repository with the program in it, whose branch adds a function that cleans a folder. */
beforeEach(async () => {
  place = await realpath(await mkdtemp(join(tmpdir(), "lervo-untried-")));
  [root, temporary] = [join(place, "root"), join(place, "t")];
  await mkdir(temporary);
  for (const path of ["untried-parts.mjs", "lib"])
    await cp(join(REPOSITORY, "scripts/quality", path), join(root, "scripts/quality", path), {
      recursive: true,
    });
  await symlink(join(REPOSITORY, "node_modules"), join(root, "node_modules"));
  await write(".gitignore", "node_modules\n.env\n");
  await write("vitest.config.mjs", 'export default { test: { include: ["src/*.test.mjs"] } };\n');
  const git = gitIn(root);
  await git("init", "-q", "-b", "main", root);
  await commit();
  await git("switch", "-qc", "work");
  await write(
    "src/clean.mjs",
    [
      'import { execFileSync } from "node:child_process";',
      "export function clean(folder) {",
      '  execFileSync("git", ["clean", "-fdxq"], { cwd: folder });',
      "}",
      "",
    ].join("\n"),
  );
  await write(
    "src/clean.test.mjs",
    [
      'import { execFileSync } from "node:child_process";',
      'import { existsSync, mkdtempSync, writeFileSync } from "node:fs";',
      'import { tmpdir } from "node:os";',
      'import { join } from "node:path";',
      'import { expect, it } from "vitest";',
      'import { clean } from "./clean.mjs";',
      'it("cleans the folder it is given", () => {',
      '  const folder = mkdtempSync(join(tmpdir(), "folder-"));',
      '  execFileSync("git", ["init", "-q", folder]);',
      '  writeFileSync(join(folder, "a"), "");',
      "  clean(folder);",
      '  expect(existsSync(join(folder, "a"))).toBe(false);',
      "});",
      "",
    ].join("\n"),
  );
  await commit();
  await write(".env", "SECRET=1\n");
});
afterEach(() => rm(place, { recursive: true, force: true }));

const command = () => [
  process.execPath,
  [join(root, "scripts/quality/untried-parts.mjs"), "--base", "main", "--here"],
];
const options = () => ({ env: { ...process.env, TMPDIR: temporary } });
const run = (...args) => {
  const [program, own] = command();
  return promisify(execFile)(program, [...own, ...args], options());
};

// Without its `cwd`, the function under test cleans wherever the tests run.
it.runIf(confines)("tries a part whose loss would clean the author's checkout", async () => {
  // What a killed run left goes when the next one starts.
  const ended = spawnSync(process.execPath, ["--eval", ""]).pid;
  await mkdir(join(temporary, `lervo-test-run-${ended}-aaaaaa/checkout`), { recursive: true });
  const { stdout } = await run();
  expect(stdout).toContain("0 left, 0 did not end, 0 unknown; 0 not tried.");
  expect(stdout).not.toContain("0 noticed by a test");
  expect(await readFile(join(root, ".env"), "utf8")).toBe("SECRET=1\n");
  // The copy is gone, too.
  expect(await readdir(temporary)).toEqual([]);
});

it.runIf(confines)(
  "leaves no copy when it is stopped again while it removes the first",
  async () => {
    const child = spawn(...command(), { ...options(), stdio: "ignore" });
    const exited = once(child, "exit");
    // The last write of the copy: a file still being written could come back after its removal.
    const copied = async () => {
      const [own] = await readdir(temporary);
      const rules = join(temporary, own ?? "", "checkout/.git/info/exclude");
      return (await readFile(rules, "utf8").catch(() => "")).includes("/node_modules");
    };
    while (!(await copied())) await setTimeout(5);
    while (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGINT");
      await setImmediate();
    }
    expect(await exited).toEqual([1, null]);
    expect(await readdir(temporary)).toEqual([]);
  },
);

it.runIf(!confines)("tries nothing where the system does not confine a trial", async () => {
  await expect(run()).rejects.toThrow("untried_parts_not_confined");
});

it("takes a time limit above nothing", async () => {
  await expect(run("--minutes", "0")).rejects.toThrow("untried_parts_minutes_invalid");
  await expect(run("--within", "none")).rejects.toThrow("untried_parts_within_invalid");
});

it("asks CI unless it is told to run here, and tries nothing when it cannot ask", async () => {
  const programs = join(place, "programs");
  await mkdir(programs);
  await writeFile(join(programs, "gh"), '#!/bin/sh\necho "$@" >> "$0.asked"\nexit 1\n', {
    mode: 0o755,
  });
  const [program, own] = command();
  const env = { ...options().env, PATH: `${programs}:${process.env.PATH}` };
  const asked = promisify(execFile)(program, own.slice(0, -1), { env });
  await expect(asked).rejects.toMatchObject({
    code: 2,
    stdout: expect.stringMatching(/^repeat_no_result: .*gh repo view/u),
  });
  expect(await readFile(join(programs, "gh.asked"), "utf8")).toMatch(/^repo view/u);
  expect(await readdir(temporary)).toEqual([]);
});

/** Pushes what the checkout committed so far, and answers where. */
async function pushed() {
  const origin = join(place, "origin");
  const git = gitIn(root);
  await git("clone", "-q", "--bare", root, origin);
  await git("remote", "add", "origin", origin);
  await git("fetch", "-q", "origin");
  return origin;
}

/** What a runner says of the checkout's change since it left `origin/main`, asked as the program does. */
async function triedOnRunner(origin) {
  const since = (await gitIn(root)("merge-base", "origin/main", "HEAD")).trim();
  const change = readChange({ git: checkoutGit(root), files: [] });
  const runner = join(place, "runner");
  await gitIn(root)("clone", "-q", origin, runner);
  await gitIn(runner)("checkout", "-q", change.base);
  await symlink(join(REPOSITORY, "node_modules"), join(runner, "node_modules"));
  const env = {
    ...options().env,
    REQUEST_BASE: change.base,
    REQUEST_PATCH: packPatch(change.patch),
    REQUEST_TRIAL: JSON.stringify({ since, minutes: 5, paths: ["src/"] }),
    RESULT_DIRECTORY: join(place, "results"),
    RUNNER_OS: "macOS",
  };
  const program = join(REPOSITORY, "scripts/quality/repeat-tests-run.mjs");
  for (const step of ["apply", "try"])
    await promisify(execFile)(process.execPath, [program, step], { cwd: runner, env });
  const result = JSON.parse(await readFile(join(env.RESULT_DIRECTORY, RESULT_FILE), "utf8"));
  return { base: change.base, ...readTrial(result) };
}

/** A file with a part no test notices: that it says `said`. */
async function writeCalling(name, said = "called") {
  await write(
    `src/${name}.mjs`,
    `export function ${name}(n, log) {\n  log("${said}");\n  return n * 2;\n}\n`,
  );
  await write(
    `src/${name}.test.mjs`,
    `import { expect, it } from "vitest";\nimport { ${name} } from "./${name}.mjs";\nit("doubles", () => expect(${name}(2, () => {})).toBe(4));\n`,
  );
}

it.runIf(confines)(
  "tries on a runner what the checkout holds but Git was never pushed",
  async () => {
    const origin = await pushed();
    await writeCalling("twice");
    await gitIn(root)("add", "-A");
    const { base, exitCode, text } = await triedOnRunner(origin);
    expect(exitCode).toBe(0);
    expect(text).toMatch(/src\/twice\.mjs:2 .*log\("called"\)/u);
    expect(text).toContain(`Tried on macOS in CI. Commit ${base}`);
  },
);

// The runner has the branch as it was pushed, before it took main in, so a base it looked for itself
// would be the older one, and main's files would count as this branch's.
it.runIf(confines)("tries the same change here and there when a merge is not pushed", async () => {
  const git = gitIn(root);
  await writeCalling("mine");
  await commit();
  const origin = await pushed();
  const mainGets = async (...file) => {
    await git("switch", "-q", "main");
    await writeCalling(...file);
    await commit();
    await git("push", "-q", "origin", "main");
    await git("switch", "-q", "work");
  };
  await mainGets("theirs");
  await git(...AUTHOR, "merge", "-q", "--no-edit", "origin/main");
  await mainGets("theirs", "since then");
  const here = (await run("--base", "origin/main", "--path", "src/")).stdout;
  const there = (await triedOnRunner(origin)).text;
  const listed = (report) => report.split("\n").filter((line) => /src\/.*:\d+ /u.test(line));
  const fileOf = (line) => line.trim().split(":")[0];
  expect(new Set(listed(here).map(fileOf))).toEqual(new Set(["src/mine.mjs"]));
  expect(listed(there).sort()).toEqual(listed(here).sort());
});

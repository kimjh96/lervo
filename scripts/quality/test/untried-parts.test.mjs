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

const REPOSITORY = resolve(import.meta.dirname, "../../..");
const confines = process.platform === "darwin";

let place;
let root;
let temporary;
const write = async (path, text) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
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
  const commit = async () => {
    await git("add", "-A");
    await git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "change");
  };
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
  [join(root, "scripts/quality/untried-parts.mjs"), "--base", "main"],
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
});

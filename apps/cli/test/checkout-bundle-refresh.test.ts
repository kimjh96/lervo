import { execFileSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { copyPrepared } from "@lervo/prepared-folder";
import { resolveProjectPaths } from "@lervo/project";
import { holdRepository, releaseRepositoryHold } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { leftByKilledWrites, refreshCheckoutBundle } from "../src/checkout-bundle-refresh.js";
import { runCli } from "../src/main.js";

const STATE = ".lervo/state/knowledge";
const PAGE = "docs/knowledge/index.md";
const SOURCE = "docs/guide.md";
const UNFINISHED_WRITE = ".lervo/state/knowledge/materialization-transaction";
const WHOLE_REFRESH_MS = 120_000;
/** No process has it: macOS and Linux both end below. */
const ENDED_PID = 999_999_999;

let directory: string;
let root: string;
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-checkout-bundle-"));
  root = resolve(directory, "repository");
  await copyPrepared("checkout-bundle", root, prepareRepository);
  await generateKnowledge(root);
}, WHOLE_REFRESH_MS);
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** An initialized repository, which has no generated knowledge yet. */
async function prepareRepository(repository: string): Promise<void> {
  execFileSync("git", ["init", "--quiet", repository]);
  await mkdir(resolve(repository, "docs"));
  await writeFile(resolve(repository, ".gitignore"), "/docs/knowledge/\n");
  await writeFile(resolve(repository, SOURCE), "# Guide\n\nThe first rule.\n");
  await run(repository, "init");
}

/** Made in each test's own copy: applying keeps a backup, and that names the folder it is of. */
async function generateKnowledge(repository: string): Promise<void> {
  const { planId } = JSON.parse(await run(repository, "knowledge", "refresh", "--json")) as {
    planId: string;
  };
  await run(repository, "knowledge", "refresh", "--apply", planId, "--json");
}

async function run(cwd: string, ...args: string[]): Promise<string> {
  const lines: string[] = [];
  const write = (line: string): void => void lines.push(line);
  const code = await runCli(args, { cwd, stdout: write, stderr: write });
  expect([code, code === 0 ? "" : lines.join("")]).toEqual([0, ""]);
  return lines.join("");
}

/** The bytes of every file under `folder`, by its path in the repository. */
async function bytesUnder(folder: string): Promise<Map<string, string>> {
  const entries = await readdir(resolve(root, folder), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return new Map(
    await Promise.all(
      files.map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        return [relative(root, file), await readFile(file, "utf8")] as const;
      }),
    ),
  );
}
const bundle = () => bytesUnder(`${STATE}/current`);
const generated = async () =>
  new Map([...(await bundle()), ...(await bytesUnder("docs/knowledge"))]);
const backups = () => readdir(resolve(resolveProjectPaths(root).data, "backups"));
const status = () =>
  execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" });

describe("the generated knowledge of a checkout (ADR-1139)", () => {
  it(
    "follows the repository's files, leaves nothing to commit, and keeps no copy",
    async () => {
      expect(await refreshCheckoutBundle(root)).toEqual({ status: "current" });
      const [before, changes, copies] = [await generated(), status(), await backups()];
      await appendFile(resolve(root, SOURCE), "\nThe second rule.\n");
      const refresh = await refreshCheckoutBundle(root);
      const after = await generated();
      const paths = [...new Set([...before.keys(), ...after.keys()])];
      const files = paths.filter((path) => before.get(path) !== after.get(path)).length;
      expect(files).toBeGreaterThan(0);
      expect(refresh).toEqual({ status: "rebuilt", files });
      expect(status()).toBe(changes);
      expect(await backups()).toEqual(copies);
      expect(await refreshCheckoutBundle(root)).toEqual({ status: "current" });
    },
    WHOLE_REFRESH_MS,
  );

  it(
    "ends what a killed rebuild left half written",
    async () => {
      const before = await bundle();
      await appendFile(resolve(root, SOURCE), "\nThe second rule.\n");
      expect(await refreshCheckoutBundle(root)).toMatchObject({ status: "rebuilt" });
      const [after, page] = [await bundle(), await readFile(resolve(root, PAGE), "utf8")];
      // A kill between two swaps: some files old, one taken aside, the folders of the write left.
      const changed = [...after].filter(([path, bytes]) => before.get(path) !== bytes);
      expect(changed.length).toBeGreaterThan(2);
      for (const [path] of changed.slice(0, Math.floor(changed.length / 2))) {
        const old = before.get(path);
        await (old === undefined
          ? rm(resolve(root, path))
          : writeFile(resolve(root, path), old, "utf8"));
      }
      const aside = resolve(root, STATE, "apply-killed", "aside");
      await mkdir(aside, { recursive: true });
      await rename(resolve(root, changed.at(-1)![0]), resolve(aside, "0"));

      expect(await refreshCheckoutBundle(root)).toMatchObject({ status: "rebuilt" });
      expect(await bundle()).toEqual(after);
      expect(await readFile(resolve(root, PAGE), "utf8")).toBe(page);
      expect(await refreshCheckoutBundle(root)).toEqual({ status: "current" });
    },
    WHOLE_REFRESH_MS,
  );

  it("names the folder of a killed write that may hold a person's save, and says when it cannot look", async () => {
    expect(await leftByKilledWrites(root)).toEqual({ status: "left", folders: [] });
    const folder = `${STATE}/apply-${ENDED_PID}-killed`;
    await mkdir(resolve(root, folder, "aside"), { recursive: true });
    await writeFile(
      resolve(root, folder, "writes.json"),
      JSON.stringify({ schemaVersion: 1, files: [{ path: PAGE, hashes: [] }] }),
    );
    await writeFile(resolve(root, folder, "aside/0"), "# My own notes\n");
    expect(await leftByKilledWrites(root)).toEqual({ status: "left", folders: [folder] });

    // A folder where the record's file belongs cannot be read as one.
    await rm(resolve(root, folder, "writes.json"));
    await mkdir(resolve(root, folder, "writes.json"));
    expect(await leftByKilledWrites(root)).toMatchObject({
      status: "left_unread",
      detail: expect.stringContaining("EISDIR") as string,
    });
  });

  it(
    "changes nothing when it would replace a person's edit or a file that Git tracks",
    async () => {
      const held = { status: "held", code: "checkout_bundle_not_rebuildable" };
      const page = await readFile(resolve(root, PAGE), "utf8");
      await appendFile(resolve(root, PAGE), "\nA note that a person wrote.\n");
      const edited = await readFile(resolve(root, PAGE), "utf8");
      const before = await bundle();
      expect(await refreshCheckoutBundle(root)).toEqual(held);
      expect(await readFile(resolve(root, PAGE), "utf8")).toBe(edited);

      await writeFile(resolve(root, PAGE), page);
      expect(await refreshCheckoutBundle(root)).toEqual({ status: "current" });
      execFileSync("git", ["-C", root, "add", "--force", "docs/knowledge"]);
      await writeFile(resolve(root, "docs/another-guide.md"), "# Another guide\n\nA third rule.\n");
      expect(await refreshCheckoutBundle(root)).toEqual(held);
      expect(await bundle()).toEqual(before);
    },
    WHOLE_REFRESH_MS,
  );

  it(
    "leaves a repository that its owner holds or whose plan is blocked, and names why a refresh failed",
    async () => {
      const before = await bundle();
      await appendFile(resolve(root, SOURCE), "\nThe second rule.\n");
      await holdRepository({ repositoryRoot: root, reason: "Looking at it." });
      expect(await refreshCheckoutBundle(root)).toEqual({
        status: "held",
        code: "repository_owner_hold",
      });
      await releaseRepositoryHold({ repositoryRoot: root });

      const layout = resolve(root, ".lervo/knowledge/document-layout.yaml");
      const kept = await readFile(layout, "utf8");
      await writeFile(layout, "routes: [\n");
      expect(await refreshCheckoutBundle(root)).toEqual({
        status: "held",
        code: "knowledge_plan_blocked",
      });
      await writeFile(layout, kept);

      // The write of another command that ended midway.
      const unfinished = resolve(root, UNFINISHED_WRITE);
      await mkdir(unfinished, { recursive: true });
      await writeFile(resolve(unfinished, "journal.json"), "{");
      expect(await refreshCheckoutBundle(root)).toMatchObject({
        status: "failed",
        code: "knowledge_recovery_required",
      });
      await rm(unfinished, { recursive: true });

      await rm(resolve(root, ".lervo/project.yaml"));
      expect(await refreshCheckoutBundle(root)).toMatchObject({
        status: "failed",
        code: expect.stringMatching(/^[a-z_]+$/u) as string,
      });
      expect(await bundle()).toEqual(before);
    },
    WHOLE_REFRESH_MS,
  );
});

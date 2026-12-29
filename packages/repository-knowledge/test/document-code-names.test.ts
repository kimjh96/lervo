import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { codeNameVerdicts } from "../src/document-code-name-history.js";
import { codeNameSources, trackedBlobs } from "../src/document-code-name-sources.js";
import { observeRemovedCodeNames, statedRemovedNames } from "../src/document-code-names.js";
import { gonePaths } from "../src/document-gone-paths.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";

const DOCUMENT = "docs/specs/runtime.md";
const SOURCE = "src/runtime.ts";
const NAME = "admitFinding";
const STATES = `# Runtime\n\nThe stage calls \`${NAME}\`.\n`;
const HOLDS = `export function ${NAME}() {}\n`;
const LACKS = "export function chooseFinding() {}\n";
const STATE = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/code-names.json`;

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function repository() {
  const directory = await mkdtemp(join(tmpdir(), "lervo-code-names-"));
  directories.push(directory);
  const root = join(directory, "repository");
  await mkdir(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await writeFile(join(root, ".git/info/exclude"), ".lervo/\n");
  const commit = async (files: Record<string, string | null>) => {
    for (const [path, content] of Object.entries(files)) {
      const file = resolve(root, path);
      if (content === null) await rm(file);
      else {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, content);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "change");
    return git("rev-parse", "HEAD");
  };
  const observe = (input: Partial<Parameters<typeof observeRemovedCodeNames>[0]> = {}) =>
    observeRemovedCodeNames({
      root,
      commit: git("rev-parse", "HEAD"),
      assembledCommit: null,
      policy: { exclude: [] },
      recordRoots: ["docs/decisions"],
      ...input,
    });
  return { directory, root, git, commit, observe };
}

const read = { status: "read", waitingDocuments: 0, undatedNames: 0 };

describe("removed code names (ADR-1066)", () => {
  it("finds a name the sources held when the line was written and hold no more", async () => {
    const r = await repository();
    const writtenIn = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    expect(await r.observe()).toEqual({ removed: new Map(), health: read });
    await r.commit({ [SOURCE]: LACKS });
    const found = await r.observe();
    expect(found).toEqual({
      removed: new Map([[DOCUMENT, [{ name: NAME, line: 3, heldIn: SOURCE, writtenIn }]]]),
      health: read,
    });
    // The kept answer says the same, and so does one read again from nothing.
    expect(await r.observe()).toEqual(found);
    await rm(resolve(r.root, STATE));
    expect(await r.observe()).toEqual(found);
  });

  it("finds nothing once the name is back, and finds it again when it leaves again", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    expect((await r.observe()).removed.size).toBe(1);
    await r.commit({ "src/other.ts": HOLDS });
    expect((await r.observe()).removed.size).toBe(0);
    await r.commit({ "src/other.ts": null });
    expect((await r.observe()).removed.size).toBe(1);
  });

  it("does not take a name the sources never held for a removed one", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: LACKS });
    expect(await r.observe()).toEqual({ removed: new Map(), health: read });
    // Neither a longer word nor another document holds the name.
    await r.commit({ [SOURCE]: `export function ${NAME}s() {}\n`, "docs/specs/other.md": STATES });
    expect(await r.observe()).toEqual({ removed: new Map(), health: read });
  });

  it("asks nothing of records, excluded paths, or files whose bytes are never sent", async () => {
    const r = await repository();
    await r.commit({
      "docs/decisions/0001-runtime.md": STATES,
      "generated/runtime.md": STATES,
      [DOCUMENT]: "# Runtime\n\nSet `secretValueName`.\n",
      ".env": "secretValueName=1\n",
      [SOURCE]: HOLDS,
    });
    await r.commit({ [SOURCE]: LACKS, ".env": "other=1\n" });
    expect((await r.observe({ policy: { exclude: ["generated/**"] } })).removed).toEqual(new Map());
    expect([...(await r.observe()).removed.keys()]).toEqual(["generated/runtime.md"]);
  });

  it("keeps asking about an older line when a line written later states the name too", async () => {
    const r = await repository();
    const writtenIn = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    await r.commit({ [DOCUMENT]: STATES.replace("\n\n", `\n\nSee \`${NAME}\` below.\n\n`) });
    expect((await r.observe()).removed.get(DOCUMENT)).toEqual([
      { name: NAME, line: 5, heldIn: SOURCE, writtenIn },
    ]);
    // A line Git cannot date does not hide one it can.
    const again = `${STATES}\nThen \`${NAME}\` ends.\n`;
    const assembledCommit = await r.commit({ [DOCUMENT]: again });
    expect((await r.observe({ assembledCommit })).removed.get(DOCUMENT)).toMatchObject([
      { line: 3, writtenIn },
    ]);
  });

  it("names the first of the lines whose commits held the name", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    const first = await r.commit({ [DOCUMENT]: `Uses \`${NAME}\`.\n${STATES}` });
    await r.commit({ [SOURCE]: LACKS });
    expect((await r.observe()).removed.get(DOCUMENT)).toEqual([
      { name: NAME, line: 1, heldIn: SOURCE, writtenIn: first },
    ]);
  });

  it("counts the documents it had no time to date and reads them the next time", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    expect(await r.observe({ datingMilliseconds: 0 })).toEqual({
      removed: new Map(),
      health: { ...read, waitingDocuments: 1 },
    });
    expect((await r.observe()).removed.size).toBe(1);
  });

  it("counts a name whose line no commit here is known to have written", async () => {
    const r = await repository();
    await r.commit({ [SOURCE]: HOLDS });
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: LACKS });
    // Lervo's own commit put the document there, so it says nothing of when the line was written.
    const undated = { removed: new Map(), health: { ...read, undatedNames: 1 } };
    expect(await r.observe({ assembledCommit: r.git("rev-parse", "HEAD") })).toEqual(undated);

    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${r.root}`, clone]);
    expect(await r.observe({ root: clone })).toEqual(undated);
    execFileSync("git", ["-C", clone, "fetch", "-q", "--unshallow"]);
    // With the whole history the answer is certain: the sources lacked it when it was written.
    expect(await r.observe({ root: clone })).toEqual({ removed: new Map(), health: read });
  });

  it("dates a line nobody can date once, until the history or the document under it differs", async () => {
    const r = await repository();
    await r.commit({ [SOURCE]: HOLDS });
    const writtenIn = await r.commit({ [DOCUMENT]: STATES });
    await r.commit({ [SOURCE]: LACKS });
    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${r.root}`, clone]);
    const noTime = { root: clone, datingMilliseconds: 0 };
    const health = { ...read, undatedNames: 1 };
    expect(await r.observe(noTime)).toMatchObject({ health: { ...read, waitingDocuments: 1 } });
    expect(await r.observe({ root: clone })).toMatchObject({ health });
    // Without time to date anything, the kept answer still says it, so no document waits.
    expect(await r.observe(noTime)).toMatchObject({ health });
    // Another cut may hold the line's commit: it is asked again, and found.
    execFileSync("git", ["-C", clone, "fetch", "-q", "--depth", "2"]);
    expect(await r.observe(noTime)).toMatchObject({ health: { ...read, waitingDocuments: 1 } });
    execFileSync("git", ["-C", clone, "fetch", "-q", "--depth", "3"]);
    expect((await r.observe({ root: clone })).removed.get(DOCUMENT)).toMatchObject([{ writtenIn }]);
  });

  it("dates a line only Lervo's commit wrote again once the repository's own document has it", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: "# Runtime\n", [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    const base = r.git("rev-parse", "HEAD");
    const assembled = async () => {
      const assembledCommit = await r.commit({ [DOCUMENT]: STATES });
      return r.observe({ assembledCommit });
    };
    expect(await assembled()).toMatchObject({ health: { ...read, undatedNames: 1 } });
    // The repository takes the line over from a branch that wrote it before the removal.
    r.git("reset", "-q", "--hard", `${base}^`);
    const writtenIn = await r.commit({ [DOCUMENT]: STATES });
    await r.commit({ [SOURCE]: LACKS });
    expect((await assembled()).removed.get(DOCUMENT)).toMatchObject([{ writtenIn }]);
  });

  it("dates a line the assembled commit only carried by the commit that wrote it", async () => {
    const r = await repository();
    const writtenIn = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    const assembledCommit = await r.commit({ [DOCUMENT]: `${STATES}\nMore.\n` });
    expect((await r.observe({ assembledCommit })).removed.get(DOCUMENT)).toEqual([
      { name: NAME, line: 3, heldIn: SOURCE, writtenIn },
    ]);
  });

  it("reads through an assembled commit that reworded a line, and dates none it added", async () => {
    const r = await repository();
    const writtenIn = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    const reworded = await r.commit({
      [DOCUMENT]: STATES.replace("stage calls", "stage now calls"),
    });
    expect((await r.observe({ assembledCommit: reworded })).removed.get(DOCUMENT)).toEqual([
      { name: NAME, line: 3, heldIn: SOURCE, writtenIn },
    ]);
    await r.commit({ [DOCUMENT]: "# Runtime\n" });
    const added = await r.commit({ [DOCUMENT]: STATES });
    expect(await r.observe({ assembledCommit: added })).toEqual({
      removed: new Map(),
      health: { ...read, undatedNames: 1 },
    });
  });

  it("does not take a history cut while it was read for a whole one", async () => {
    const r = await repository();
    await r.commit({ [SOURCE]: HOLDS });
    const commit = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: LACKS });
    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${r.root}`, clone]);
    const verdicts = (root: string) =>
      codeNameVerdicts({
        ...{ root, commit, assembledCommit: null, path: DOCUMENT },
        ...{ isSource: () => true, isEvidence: () => true },
        // The history was whole when it was asked about, before the lines were read.
        shallow: false,
        mentions: [{ name: NAME, lines: [3] }],
      });
    expect(await verdicts(clone)).toEqual(new Map([[NAME, { verdict: "undated" }]]));
    expect(await verdicts(r.root)).toEqual(new Map([[NAME, { verdict: "never" }]]));
  });

  it("keeps no undated answer from a history that was cut while it was dated", async () => {
    const r = await repository();
    const writtenIn = await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", `file://${r.root}`, clone]);
    const fetch = (...args: string[]) =>
      execFileSync("git", ["-C", clone, "fetch", "-q", ...args], { encoding: "utf8" });
    const cutWhileDating = {
      ...{ root: clone, commit: r.git("rev-parse", "HEAD"), assembledCommit: null },
      ...{ policy: { exclude: [] }, recordRoots: ["docs/decisions"] },
      // Read once the cut is known and before the first line is dated.
      get datingMilliseconds() {
        fetch("--depth", "1");
        return 60_000;
      },
    };
    expect(await observeRemovedCodeNames(cutWhileDating)).toMatchObject({
      health: { ...read, undatedNames: 1 },
    });
    fetch("--unshallow");
    expect((await r.observe({ root: clone })).removed.get(DOCUMENT)).toMatchObject([{ writtenIn }]);
  });

  it("finds a removed name also when a line below it cannot be dated", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: LACKS });
    await r.commit({});
    const writtenIn = await r.commit({
      [DOCUMENT]: `Uses \`${NAME}\`.\n${STATES}`,
      [SOURCE]: HOLDS,
    });
    await r.commit({ [SOURCE]: LACKS });
    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", "--depth", "3", `file://${r.root}`, clone]);
    expect((await r.observe({ root: clone })).removed.get(DOCUMENT)).toMatchObject([
      { line: 1, writtenIn },
    ]);
  });

  it("names a source the scanner keeps as the one that held the name", async () => {
    const r = await repository();
    const writtenIn = await r.commit({
      [DOCUMENT]: STATES,
      [SOURCE]: HOLDS,
      "generated/runtime.ts": HOLDS,
    });
    await r.commit({ [SOURCE]: LACKS, "generated/runtime.ts": LACKS });
    const { removed } = await r.observe({ policy: { exclude: ["generated/**"] } });
    expect(removed.get(DOCUMENT)).toEqual([{ name: NAME, line: 3, heldIn: SOURCE, writtenIn }]);
  });

  it("starts again from a damaged state and from one made under another policy", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    await r.commit({ [SOURCE]: LACKS });
    const found = await r.observe();
    const kept = JSON.parse(await readFile(resolve(r.root, STATE), "utf8")) as object;
    for (const damaged of ["{", JSON.stringify({ ...kept, holders: 1 })]) {
      await writeFile(resolve(r.root, STATE), damaged);
      expect(await r.observe()).toEqual(found);
    }
    expect((await r.observe({ policy: { exclude: ["docs/specs/**"] } })).removed.size).toBe(0);
    expect(await r.observe()).toEqual(found);
  });

  it("says what stopped it and never calls the documents clean", async () => {
    const r = await repository();
    await r.commit({ [DOCUMENT]: STATES, [SOURCE]: HOLDS });
    const { removed, health } = await r.observe({ commit: "0".repeat(40) });
    expect(removed.size).toBe(0);
    expect(health).toMatchObject({
      status: "unavailable",
      reasonCode: "freshness_code_names_unreadable",
    });
    expect((health as { detail: string }).detail).not.toBe("");
  });

  it("states a removed name at its line in the present bytes until it is answered", () => {
    const removed = Array.from({ length: 20 }, (_, index) => ({
      ...{ name: `removedName${index}x`, line: 1, heldIn: SOURCE, writtenIn: "a".repeat(40) },
    }));
    const content = removed.map(({ name }) => `Call \`${name}\`.`).join("\n");
    const stated = statedRemovedNames(content, removed, ["removedName0x"]);
    // One finding asks about sixteen; the rest follow once these are answered.
    expect(stated.map(({ name, line }) => [name, line])).toEqual(
      removed.slice(1, 17).map(({ name }, index) => [name, index + 2]),
    );
    expect(statedRemovedNames("Nothing.", removed, [])).toEqual([]);
    // Of several lines, the one nearest to the judged line: the text above may have moved.
    const moved = `${"Call \`removedName1x\`.\n".repeat(2)}\n\n\nCall \`removedName1x\`.\n`;
    const judged = [{ ...removed[1]!, line: 5 }];
    expect(statedRemovedNames(moved, judged, [])).toMatchObject([{ line: 6 }]);
  });
});

describe("the names the sources of a commit lack", () => {
  it("says the same from a kept answer as from nothing, whatever moved in between", async () => {
    const r = await repository();
    const names = ["firstNamed", "secondNamed", "thirdNamed", "neverNamed"];
    const at = async (commit: string, kept: Awaited<ReturnType<typeof codeNameSources>> | null) =>
      codeNameSources({
        ...{ root: r.root, commit, names, kept },
        sources: (await trackedBlobs(r.root, commit, () => false)).sources,
      });
    const steps: Record<string, string | null>[] = [
      { "src/a.ts": "firstNamed secondNamed", "src/b.ts": "thirdNamed" },
      // The holder of the second name loses it while another file, unchanged, has the third.
      { "src/a.ts": "firstNamed", "src/c.ts": "nothing" },
      { "src/a.ts": null, "src/d.ts": "secondNamed" },
      { "src/b.ts": "firstNamed", "src/d.ts": "secondNamed again" },
    ];
    let kept: Awaited<ReturnType<typeof codeNameSources>> | null = null;
    const absent: string[][] = [];
    for (const step of steps) {
      const commit = await r.commit(step);
      kept = await at(commit, kept);
      absent.push([...kept.absent].sort());
      expect([...kept.absent].sort()).toEqual([...(await at(commit, null)).absent].sort());
    }
    expect(absent).toEqual([
      ["neverNamed"],
      ["neverNamed", "secondNamed"],
      ["firstNamed", "neverNamed"],
      ["neverNamed", "thirdNamed"],
    ]);
    // A name first stated now may stand in a source that did not change.
    const head = r.git("rev-parse", "HEAD");
    const { sources } = await trackedBlobs(r.root, head, () => false);
    const first = await codeNameSources({
      ...{ root: r.root, commit: head, sources, names: ["neverNamed"], kept: null },
    });
    const next = await r.commit({ "src/e.ts": "nothing" });
    const later = await codeNameSources({
      ...{ root: r.root, commit: next, names: [...names, "nothing"], kept: first },
      sources: (await trackedBlobs(r.root, next, () => false)).sources,
    });
    expect([...later.absent].sort()).toEqual(["neverNamed", "thirdNamed"]);
    // A kept commit Git no longer has says nothing about what changed since.
    const gone = { ...kept!, commit: "0".repeat(40), absent: new Set(["firstNamed"]) };
    const again = await at(r.git("rev-parse", "HEAD"), { ...gone, holders: new Map() });
    expect([...again.absent].sort()).toEqual(["neverNamed", "thirdNamed"]);
  });
});

describe("removed paths (ADR-1094)", () => {
  const states = (...paths: string[]) =>
    `# Runtime\n\n${paths.map((path) => `See \`${path}\`.`).join("\n")}\n`;

  it("finds a file and a folder that were there when the line was written and are gone", async () => {
    const r = await repository();
    const paths = ["src/runtime.ts", "src/parts", "docs/specs/other.md"];
    const writtenIn = await r.commit({
      [DOCUMENT]: states(...paths),
      "src/runtime.ts": LACKS,
      "src/parts/one.ts": LACKS,
      "docs/specs/other.md": "# Other\n",
    });
    expect(await r.observe()).toEqual({ removed: new Map(), health: read });
    await r.commit({
      "src/runtime.ts": null,
      "src/parts/one.ts": null,
      "docs/specs/other.md": null,
    });
    const found = await r.observe();
    expect(found).toEqual({
      removed: new Map([
        [DOCUMENT, paths.map((name, at) => ({ name, line: 3 + at, heldIn: name, writtenIn }))],
      ]),
      health: read,
    });
    expect(await r.observe()).toEqual(found);
    await r.commit({ "src/runtime.ts": LACKS });
    expect((await r.observe()).removed.get(DOCUMENT)?.map(({ name }) => name)).toEqual(
      paths.slice(1),
    );
  });

  it("does not take a path that was not there for a removed one", async () => {
    const r = await repository();
    await r.commit({ "src/old.ts": LACKS });
    await r.commit({ "src/old.ts": null });
    // Written after it left, a file no commit holds, and a part of a longer name.
    await r.commit({ [DOCUMENT]: states("src/old.ts", "dist/cli.js", "src/runtime") });
    expect(await r.observe()).toEqual({ removed: new Map(), health: read });
  });

  it("knows a path that the scanner leaves out or that is a link as there", async () => {
    const r = await repository();
    await r.commit({ "src/runtime.ts": LACKS });
    // There before the line that names it, or it would be a path that never was.
    await symlink("runtime.ts", resolve(r.root, "src/link.ts"));
    await r.commit({
      [DOCUMENT]: states("generated/out.ts", "src/link.ts", ".github/workflows"),
      "generated/out.ts": LACKS,
      ".github/workflows/ci.yml": "on: push\n",
    });
    const exclude = ["generated/**"];
    expect((await r.observe({ policy: { exclude } })).removed).toEqual(new Map());
    // Gone, it is still none of what the scanner may name.
    await r.commit({ "generated/out.ts": null });
    expect((await r.observe({ policy: { exclude } })).removed).toEqual(new Map());
    expect((await r.observe()).removed.size).toBe(1);
  });

  it("names no path that may hold secrets, and none a line tells as past", async () => {
    const r = await repository();
    await r.commit({
      [DOCUMENT]: `${states("config/credentials.json")}\n\`src/runtime.ts\` was removed.\n`,
      "config/credentials.json": "{}\n",
      "src/runtime.ts": LACKS,
    });
    await r.commit({ "config/credentials.json": null, "src/runtime.ts": null });
    expect((await r.observe()).removed).toEqual(new Map());
  });

  it("does not call a path gone that a link or a submodule took the folder of", async () => {
    const r = await repository();
    const paths = ["lib/a.ts", "vendor/lib/a.ts", "local/a.ts", "staged/a.ts", "src/a.ts"];
    await r.commit({
      [DOCUMENT]: states(...paths),
      ...Object.fromEntries(paths.map((path) => [path, LACKS])),
    });
    const revision = await r.commit({
      ...Object.fromEntries(paths.map((path) => [path, null])),
      "packages/lib/a.ts": LACKS,
    });
    for (const folder of ["lib", "vendor", "local"])
      await rm(resolve(r.root, folder), { recursive: true, force: true });
    await symlink("packages/lib", resolve(r.root, "lib"));
    r.git("add", "lib");
    r.git("update-index", "--add", "--cacheinfo", `160000,${revision},vendor/lib`);
    r.git("commit", "-q", "-m", "take the folders");
    // A link that no commit holds, which Git's question about ignored paths does not pass.
    await symlink("packages/lib", resolve(r.root, "local"));
    // A submodule that only the index holds, which it does not pass either.
    r.git("update-index", "--add", "--cacheinfo", `160000,${revision},staged`);
    const stated = async () => {
      const { removed, health } = await r.observe();
      expect(health).toEqual(read);
      return removed.get(DOCUMENT)?.map(({ name }) => name);
    };
    expect(await stated()).toEqual(["staged/a.ts", "src/a.ts"]);
    // The commit still holds the link that the checkout lost.
    await rm(resolve(r.root, "lib"));
    expect(await stated()).toEqual(["staged/a.ts", "src/a.ts"]);
  });

  it("does not call a path gone that the repository ignores now", async () => {
    const r = await repository();
    const paths = ["bin/tool", "dist/cli.js", "packages/core/dist", "src/a.ts"];
    await r.commit({
      [DOCUMENT]: states(...paths),
      "bin/tool": LACKS,
      "dist/cli.js": LACKS,
      "packages/core/dist/index.js": LACKS,
      "src/a.ts": LACKS,
    });
    // The second rule ignores the files of a folder and not its folders.
    await r.commit({ ".gitignore": "dist/\nbin/*\n!bin/*/\n", "src/a.ts": null });
    r.git("rm", "-q", "-r", "--cached", "bin", "dist", "packages/core/dist");
    r.git("commit", "-q", "-m", "build it instead");
    const stated = async () =>
      (await r.observe()).removed.get(DOCUMENT)?.map(({ name }) => name) ?? [];
    expect(await stated()).toEqual(["src/a.ts"]);
    // A checkout that has not built them reads the same.
    await rm(resolve(r.root, "bin"), { recursive: true });
    await rm(resolve(r.root, "dist"), { recursive: true });
    await rm(resolve(r.root, "packages"), { recursive: true });
    expect(await stated()).toEqual(["src/a.ts"]);
    await r.commit({ ".gitignore": null });
    expect(await stated()).toEqual(paths);
  });

  it("leaves out alone a path that Git gives no answer about", async () => {
    const r = await repository();
    const long = `${"a".repeat(300)}/b`;
    const links = ["node_modules/typescript", "local/current"];
    await r.commit({
      [DOCUMENT]: states("src/a.ts", "local/behind", "local/behind/a.ts", ...links, long),
      [`${DOCUMENT}.other.md`]: STATES,
      [SOURCE]: HOLDS,
      "src/a.ts": LACKS,
      "local/behind/a.ts": LACKS,
      ".gitignore": "node_modules/\n",
    });
    await r.commit({ [SOURCE]: LACKS, "src/a.ts": null, "local/behind/a.ts": null });
    const stated = async () => {
      const { removed, health } = await r.observe();
      expect(health).toEqual(read);
      return [...removed.values()].flat().map(({ name }) => name);
    };
    const all = await stated();
    expect(all.toSorted()).toEqual([NAME, "local/behind", "local/behind/a.ts", "src/a.ts"]);
    // The links pnpm makes, one that nobody ignores, and one in the place of a removed folder.
    for (const link of [...links, "local/behind"]) {
      await rm(resolve(r.root, link), { recursive: true, force: true });
      await mkdir(dirname(resolve(r.root, link)), { recursive: true });
      await symlink("../packages", resolve(r.root, link));
    }
    expect((await stated()).toSorted()).toEqual([NAME, "src/a.ts"]);
  });

  it("says that Git answered nothing, and does not take every path for a refused one", async () => {
    const r = await repository();
    const tracked = { paths: new Set<string>(), elsewhere: new Set<string>() };
    await expect(gonePaths(r.directory, tracked, ["src/a.ts"])).rejects.toMatchObject({
      code: 128,
    });
  });

  it("does not date a path from a history that was cut", async () => {
    const r = await repository();
    await r.commit({ "src/runtime.ts": LACKS });
    await r.commit({ [DOCUMENT]: states("src/runtime.ts") });
    await r.commit({ "src/runtime.ts": null });
    const clone = join(r.directory, "clone");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${r.root}`, clone]);
    const seen = await r.observe({ root: clone });
    expect(seen).toEqual({ removed: new Map(), health: { ...read, undatedNames: 1 } });
  });
});

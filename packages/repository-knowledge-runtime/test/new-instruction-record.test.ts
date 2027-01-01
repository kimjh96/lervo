// ADR-1219: the record of new instructions follows the base branch in a real repository.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  movedInstructions,
  readNewInstructions,
  refreshNewInstructions,
} from "../src/new-instruction-record.js";

const execute = promisify(execFile);
const NOW = new Date("2027-01-20T00:00:00.000Z");
/** The number of the first change seen at `NOW`; each later one is one more. */
const FIRST = NOW.getTime();
const daysBefore = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-new-instructions-"));
  await git("init", "-q", "-b", "main");
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function git(...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  return (await execute("git", ["-C", root, ...identity, ...args])).stdout.trim();
}

/** Commits `files` as of `days` before now; null takes a file away. */
async function commit(days: number, files: Record<string, string | null>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    const file = resolve(root, path);
    await mkdir(dirname(file), { recursive: true });
    await (content === null ? rm(file) : writeFile(file, content));
  }
  await git("add", "-A");
  const at = daysBefore(days).toISOString();
  await execute(
    "git",
    ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", "commit", "-qm", "x"],
    { env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } },
  );
  return git("rev-parse", "HEAD");
}

const said = async () =>
  (await readNewInstructions(root))!.texts.flatMap(({ statements }) =>
    statements.map(({ text, sequence }) => [text, sequence]),
  );

describe("the record of new instructions", () => {
  it("holds what the base branch says now and did not say ten days ago", async () => {
    const first = await commit(30, {
      "AGENTS.md": "Push.\n\nSee [a](docs/a.md).\n",
      "docs/a.md": "# A\n",
    });
    await commit(3, {
      "docs/a.md":
        "# A\n\n## Numbers\n\nRun `node scripts/take.mjs x` or `node scripts/gone.mjs`.\n",
      "scripts/take.mjs": "",
    });
    const revision = await commit(1, { "AGENTS.md": "Push. Ask first.\n\nSee [a](docs/a.md).\n" });
    // Another branch with words of its own is no base.
    await git("switch", "-qc", "feature");
    await commit(0, { "AGENTS.md": "Only here.\n" });
    await refreshNewInstructions(root, NOW);
    expect(await readNewInstructions(root)).toEqual({
      schemaVersion: 1,
      branch: "main",
      revision,
      since: first,
      sequence: FIRST,
      texts: [
        {
          path: "AGENTS.md",
          heading: "",
          statements: [{ text: "Ask first.", sequence: FIRST }],
          names: [],
        },
        {
          path: "docs/a.md",
          heading: "Numbers",
          statements: [
            { text: "Run `node scripts/take.mjs x` or `node scripts/gone.mjs`.", sequence: FIRST },
          ],
          names: ["scripts/take.mjs"],
        },
      ],
      changed: [],
      withdrawn: [],
    });
  });

  it("numbers each change, withdraws what is no longer said, and forgets what is old", async () => {
    await commit(30, { "AGENTS.md": "Push.\n" });
    await commit(8, { "AGENTS.md": "Push. Ask first.\n" });
    await refreshNewInstructions(root, NOW);
    await commit(2, { "AGENTS.md": "Push. Ask first. Name the base.\n" });
    await refreshNewInstructions(root, NOW);
    const both = [
      ["Ask first.", FIRST],
      ["Name the base.", FIRST + 1],
    ];
    expect(await said()).toEqual(both);
    await commit(1, { "AGENTS.md": "Push. Ask first.\n" });
    await refreshNewInstructions(root, NOW);
    expect(await said()).toEqual([["Ask first.", FIRST]]);
    expect((await readNewInstructions(root))!.withdrawn).toMatchObject([
      { text: "Name the base.", sequence: FIRST + 1, withdrawnSequence: FIRST + 2 },
    ]);
    // Three days later the first rule is no longer new, and it is still said: nothing to tell.
    await refreshNewInstructions(root, daysBefore(-3));
    expect(await said()).toEqual([]);
    expect(await readNewInstructions(root)).toMatchObject({ sequence: FIRST + 2, withdrawn: [{}] });
    await commit(-4, { "README.md": "x\n" });
    await refreshNewInstructions(root, daysBefore(-20));
    expect((await readNewInstructions(root))!.withdrawn).toEqual([]);
  });

  it("keeps the number of what stays when the sentence before it is no longer new", async () => {
    await commit(30, { "AGENTS.md": "Push.\n" });
    await commit(8, { "AGENTS.md": "Push. Ask first.\n" });
    await commit(4, { "AGENTS.md": "Push. Ask first. Name the base.\n" });
    await refreshNewInstructions(root, NOW);
    await refreshNewInstructions(root, daysBefore(-3));
    expect(await said()).toEqual([["Name the base.", FIRST]]);
    expect(await readNewInstructions(root)).toMatchObject({ sequence: FIRST, withdrawn: [] });
    // Nor is a sentence new that only moved under another heading.
    await commit(-3, { "AGENTS.md": "Push. Ask first.\n\n## Names\n\nName the base.\n" });
    await refreshNewInstructions(root, daysBefore(-3));
    expect(await readNewInstructions(root)).toMatchObject({
      sequence: FIRST,
      texts: [{ heading: "Names", statements: [{ sequence: FIRST }] }],
      withdrawn: [],
    });
  });

  it("does not call text withdrawn that another instruction document says now", async () => {
    await commit(30, { "AGENTS.md": "See [a](docs/a.md).\n", "docs/a.md": "# A\n" });
    await commit(2, { "AGENTS.md": "Ask first.\n\nSee [a](docs/a.md).\n" });
    await refreshNewInstructions(root, NOW);
    await commit(1, { "AGENTS.md": "See [a](docs/a.md).\n", "docs/a.md": "# A\n\nAsk first.\n" });
    await refreshNewInstructions(root, NOW);
    expect((await readNewInstructions(root))!.withdrawn).toEqual([]);
  });

  it("drops a withdrawn text that is said again", () => {
    const text = { path: "AGENTS.md", heading: "", statements: ["Ask first."], names: [] };
    const moved = { branch: "main", revision: "b", since: "a", changed: [] };
    const first = movedInstructions(null, { ...moved, texts: [text], says: () => true }, NOW);
    const gone = movedInstructions(first, { ...moved, texts: [], says: () => false }, NOW);
    expect(gone).toMatchObject({
      sequence: FIRST + 1,
      withdrawn: [{ withdrawnSequence: FIRST + 1 }],
    });
    const again = movedInstructions(gone, { ...moved, texts: [text], says: () => true }, NOW);
    expect(again).toMatchObject({
      sequence: FIRST + 2,
      texts: [{ statements: [{ sequence: FIRST + 2 }] }],
      withdrawn: [],
    });
  });

  it("compares a repository younger than ten days with its first commit", async () => {
    const first = await commit(2, { "AGENTS.md": "Push.\n" });
    await commit(1, { "AGENTS.md": "Push. Ask first.\n" });
    await refreshNewInstructions(root, NOW);
    expect(await readNewInstructions(root)).toMatchObject({ since: first });
    expect(await said()).toEqual([["Ask first.", FIRST]]);
  });

  it("writes nothing while neither commit moved, nor in a repository without a base", async () => {
    await commit(30, { "AGENTS.md": "Push.\n" });
    await refreshNewInstructions(root, NOW);
    const path = resolve(root, ".lervo/state/new-instructions.json");
    const before = [(await stat(path)).ino, await readFile(path, "utf8")];
    await refreshNewInstructions(root, NOW);
    expect([(await stat(path)).ino, await readFile(path, "utf8")]).toEqual(before);
    await rm(path);
    await git("branch", "-m", "elsewhere");
    await refreshNewInstructions(root, NOW);
    expect(await readNewInstructions(root)).toBeNull();
  });

  it("says that a damaged record cannot be read, and writes the next look over it", async () => {
    await commit(30, { "AGENTS.md": "Push.\n" });
    await commit(1, { "AGENTS.md": "Push. Ask first.\n" });
    const path = resolve(root, ".lervo/state/new-instructions.json");
    await mkdir(dirname(path), { recursive: true });
    for (const damaged of ["{broken", '{"schemaVersion":2,"sequence":1}']) {
      await writeFile(path, damaged);
      await expect(readNewInstructions(root)).rejects.toMatchObject({
        code: "new_instructions_unreadable",
      });
      await refreshNewInstructions(root, NOW);
      // Its number is past every one the lost record gave, so a session told of those hears of it.
      expect(await said()).toEqual([["Ask first.", FIRST]]);
    }
  });
});

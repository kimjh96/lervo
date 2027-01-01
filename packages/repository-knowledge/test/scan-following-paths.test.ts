import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { SkillManifest } from "@lervo/schemas";
import { hashSkillPackage } from "@lervo/skills";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  scanConfiguredKeepingFiles,
} from "../src/index.js";
import { REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { RepositoryScanObservations } from "../src/scan-observations.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { structuralPublicationHeader } from "../src/structural-publication-ownership.js";
import {
  commit,
  git,
  groupsOf,
  inspected,
  later,
  PROJECT,
  recordMove,
  removeRepositories,
  repository,
  write,
} from "./followed-scan-fixture.js";

vi.mock("../src/scanner.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner.js")>();
  return {
    ...original,
    scanRepositoryKnowledgeFingerprinted: vi.fn(original.scanRepositoryKnowledgeFingerprinted),
  };
});
vi.mock("../src/kept-scan-group.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/kept-scan-group.js")>();
  return { ...original, keptScanGroup: vi.fn(original.keptScanGroup) };
});
vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...original, readRepositoryFile: vi.fn(original.readRepositoryFile) };
});

afterEach(removeRepositories);

type Change = (root: string) => Promise<unknown>;
type Case = [name: string, change: Change, came: string[], went: string[], earlier?: Change];

const at = (root: string, path: string) => resolve(root, path);
const move = (root: string, from: string, to: string) => rename(at(root, from), at(root, to));
const remove = (root: string, path: string) => rm(at(root, path), { recursive: true });
const NOTE = "notes/ignored.txt";
const CODE = "export const came = 1;\n";
/** Two documents of one folder, one of them two folders further down. */
const DEEP_GUIDES = ["guides/first.md", "guides/deep/er/second.md"];
const writeDeepGuides: Change = async (root) => {
  for (const path of DEEP_GUIDES) await write(root, path, "# Guide\n");
};

async function policyWith(root: string, from: RegExp, to: string): Promise<void> {
  const policy = at(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
  const text = await readFile(policy, "utf8");
  expect(text).toMatch(from);
  await writeFile(policy, text.replace(from, to));
}

async function skillManifest(root: string, uri: string): Promise<string> {
  const manifest: SkillManifest = {
    schemaVersion: 1,
    skillId: "repository/check",
    version: "1.0.0",
    contentHash: await hashSkillPackage(at(root, uri)),
    source: { kind: "project", uri, publisher: { id: "fixture", name: "Fixture" } },
    supportedRoles: ["developer"],
    compatibility: {
      providers: { mode: "any" },
      minimumRuntimeVersion: "0.1.0",
      platforms: [process.platform as "darwin" | "linux" | "win32"],
      requiredTools: [],
      unknownIsCompatible: false,
    },
    requiredCapabilities: ["filesystem.read"],
    contracts: {
      inputSchemaRef: "lervo-schema://skill/input/v1",
      outputSchemaRef: "lervo-schema://skill/output/v1",
    },
    trust: { level: "untrusted", signatureStatus: "unsigned" },
    enabledScope: { kind: "user" },
    pinned: false,
  };
  return `${JSON.stringify(manifest)}\n`;
}

describe("a scan follows the paths that came and went", () => {
  const cases: Case[] = [
    ["a file is added", (root) => write(root, "src/a.ts", CODE), ["src/a.ts"], []],
    ["a file is removed", (root) => remove(root, "src/main.ts"), [], ["src/main.ts"]],
    [
      "a file is renamed in its folder",
      (root) => move(root, "src/main.ts", "src/named.ts"),
      ["src/named.ts"],
      ["src/main.ts"],
    ],
    [
      "a file moves between folders",
      (root) => move(root, "src/main.ts", "docs/main.ts"),
      ["docs/main.ts"],
      ["src/main.ts"],
    ],
    [
      "the first and the last path of the scan come",
      async (root) => {
        await write(root, "!first.md", "# First\n");
        await write(root, "zzz/last.md", "# Last\n");
      },
      ["!first.md", "zzz/last.md"],
      [],
    ],
    [
      "folders in folders come",
      async (root) => {
        await write(root, "new/one/a.md", "# A\n");
        await write(root, "new/one/two/b.md", "# B\n");
        await write(root, "new/ch.md", "# Ch\n");
        await write(root, "new/h.md", "# H\n");
      },
      ["new/one/a.md", "new/one/two/b.md", "new/ch.md", "new/h.md"],
      [],
    ],
    [
      "a folder goes with what is in it",
      (root) => remove(root, "docs/specs"),
      [],
      ["docs/specs/plan.md"],
    ],
    [
      "a folder is renamed",
      (root) => move(root, "docs/specs", "docs/plans"),
      ["docs/plans/plan.md"],
      ["docs/specs/plan.md"],
    ],
    [
      "a folder takes the place of a file, and a file that of a folder",
      async (root) => {
        await remove(root, "settings.json");
        await write(root, "settings.json/deep.md", "# Deep\n");
        await remove(root, "notes");
        await write(root, "notes", "A file now.\n");
      },
      ["settings.json/deep.md", "notes"],
      ["settings.json", NOTE],
    ],
    [
      "a link takes the place of a file and of a folder",
      async (root) => {
        await remove(root, "src/main.ts");
        await symlink("part-1.ts", at(root, "src/main.ts"));
        await move(root, "docs/specs", "elsewhere");
        await symlink("../elsewhere", at(root, "docs/specs"));
      },
      ["src/main.ts", "docs/specs", "elsewhere/plan.md"],
      ["docs/specs/plan.md"],
    ],
    [
      "a link goes and a file takes its place",
      async (root) => {
        await remove(root, "src/link.ts");
        await write(root, "src/link.ts", CODE);
      },
      ["src/link.ts"],
      [],
      (root) => symlink("main.ts", at(root, "src/link.ts")),
    ],
    [
      "files that are only listed come",
      async (root) => {
        await write(root, "assets/second.png", "no image");
        await write(root, "assets/nul.txt", "\0\0");
        await write(root, "assets/secret.pem", "a key");
        await write(root, ".agents/skills/check/assets/more.bin", "more");
      },
      [
        ...["assets/second.png", "assets/nul.txt", "assets/secret.pem"],
        ".agents/skills/check/assets/more.bin",
      ],
      [],
    ],
    [
      "excluded files come and go",
      async (root) => {
        await write(root, "vendor/two.txt", "two");
        await write(root, "vendored.txt", "in the scan");
        await remove(root, "out.excluded");
        await write(root, "in.excluded", "in");
      },
      ["vendored.txt", "in.excluded"],
      ["out.excluded"],
      async (root) => {
        await policyWith(root, /^exclude:$/mu, 'exclude:\n  - "*.excluded"');
        await write(root, "out.excluded", "out");
        await write(root, "vendor/one.txt", "one");
      },
    ],
    [
      "a generated page comes, and one goes",
      async (root) => {
        await write(root, "docs/knowledge/new.md", `${structuralPublicationHeader}\n# New\n`);
        await remove(root, "docs/knowledge/old.md");
      },
      [],
      [],
      (root) => write(root, "docs/knowledge/old.md", `${structuralPublicationHeader}\n# Old\n`),
    ],
    [
      "a file comes that Git ignores, and Finder metadata",
      async (root) => {
        await write(root, "src/new.log", "log");
        await write(root, "src/.DS_Store", "metadata");
      },
      [],
      [],
      (root) => write(root, ".gitignore", ".lervo/state/\n*.log\n"),
    ],
    [
      "Git ignores an untracked folder",
      (root) => write(root, ".gitignore", ".lervo/state/\nnotes/\n"),
      [".gitignore"],
      [NOTE],
      async (root) => git(root, "rm", "-q", "--cached", NOTE),
    ],
    [
      "Git no longer ignores a folder and a file",
      (root) => write(root, ".gitignore", ".lervo/state/\n"),
      [".gitignore", NOTE, "src/old.log"],
      [],
      async (root) => {
        git(root, "rm", "-q", "--cached", NOTE);
        await write(root, "src/old.log", "log");
        await write(root, ".gitignore", ".lervo/state/\nnotes/\n*.log\n");
      },
    ],
    [
      "a file comes beside the name that the scan gives the revision",
      (root) => write(root, "@git/two.md", "# Two\n"),
      ["@git/two.md"],
      [],
      (root) => write(root, "@git/one.md", "# One\n"),
    ],
    [
      "a folder becomes a working tree of its own",
      (root) => write(root, "docs/specs/.git", "gitdir: elsewhere\n"),
      [],
      ["docs/specs/plan.md"],
    ],
    [
      "Git ignores a folder that holds folders",
      (root) => write(root, ".gitignore", ".lervo/state/\nguides/\n"),
      [".gitignore"],
      DEEP_GUIDES,
      writeDeepGuides,
    ],
    [
      "a folder that holds folders becomes a working tree of its own",
      (root) => write(root, "guides/.git", "gitdir: elsewhere\n"),
      [],
      DEEP_GUIDES,
      writeDeepGuides,
    ],
    [
      "a folder is no longer a working tree of its own",
      (root) => remove(root, "docs/specs/.git"),
      ["docs/specs/plan.md"],
      [],
      (root) => write(root, "docs/specs/.git", "gitdir: elsewhere\n"),
    ],
    [
      "one is edited, one comes, one goes, and the revision moves",
      async (root) => {
        await write(root, "src/main.ts", "export const answer = 7;\n");
        await write(root, "src/came.ts", CODE);
        await remove(root, "src/part-5.ts");
        commit(root);
      },
      ["src/main.ts", "src/came.ts", "@git/HEAD"],
      ["src/part-5.ts"],
    ],
  ];

  it.each(cases)("when %s", async (_name, change, came, went, earlier) => {
    const root = await repository();
    await earlier?.(root);
    later();
    const before = await inspected(root);
    await change(root);
    later();
    const after = await inspected(root);
    // A group that lost its last source is made by nobody.
    const left = new Set(groupsOf(...after.scan.sources.map(({ path }) => path)));
    const groups = groupsOf(...came, ...went).filter((group) => left.has(group));
    expect({ full: after.full, groups: after.groups }).toEqual({ full: false, groups });
    const had = new Set(before.scan.sources.map(({ path }) => path));
    const has = new Set(after.scan.sources.map(({ path }) => path));
    expect([...had].filter((path) => !has.has(path)).sort()).toEqual([...went].sort());
    expect(came.filter((path) => !has.has(path))).toEqual([]);
    expect(after.read.filter((path) => path.startsWith("src/part-"))).toEqual([]);
    // What was stored for it is followed too, and holds.
    expect(await inspected(root)).toMatchObject({ full: false, groups: [] });
  });

  it("follows each of many changes from the scan the last one left", async () => {
    const root = await repository();
    await inspected(root);
    const steps: Change[] = [
      (path) => write(path, "src/deep/a.ts", CODE),
      (path) => write(path, "src/deep/b.ts", CODE),
      (path) => move(path, "src/deep", "src/deeper"),
      (path) => remove(path, "src/deeper/a.ts"),
      (path) => write(path, "src/deeper/b.ts", `${CODE}\n`),
      (path) => remove(path, "src/deeper"),
      (path) => mkdir(at(path, "src/empty")),
      (path) => write(path, "src/deep/a.ts", CODE),
      // Another working tree in a folder that came, and its end, which moves no listing that is read.
      (path) => write(path, "src/tree/.git", "gitdir: elsewhere\n"),
      (path) => write(path, "src/tree/b.ts", CODE),
      (path) => remove(path, "src/tree/.git"),
      (path) => remove(path, "src/tree"),
      // Git ignores what it did not, and then no longer.
      (path) => write(path, "src/deep/a.log", "log"),
      (path) => write(path, ".gitignore", ".lervo/state/\n*.log\n"),
      (path) => write(path, ".gitignore", ".lervo/state/\n"),
    ];
    for (const step of steps) {
      await step(root);
      later();
      expect((await inspected(root)).full).toBe(false);
    }
  });

  it("follows a file that came just before it, whose stamp vouches for nothing yet", async () => {
    const root = await repository();
    await inspected(root);
    vi.useRealTimers();
    for (const answer of [1, 2, 3]) {
      await write(root, "src/came.ts", `export const came = ${answer};\n`);
      const { full, scan } = await inspected(root);
      expect(full).toBe(false);
      const source = scan.sources.find(({ path }) => path === "src/came.ts");
      expect(source?.content).toContain(`${answer}`);
    }
  });

  it.each([
    ["an image", "assets/came.png", "not really an image"],
    ["a text over the limit", "docs/long.md", "a".repeat(1_100_000)],
    ["a file with a secret's name", "came.key", "key"],
    ["a skill's binary file", ".agents/skills/check/assets/came.bin", "came"],
    ["a generated page", "docs/knowledge/came.md", `${structuralPublicationHeader}\n# Came\n`],
  ])("still follows %s that came just before a scan", async (_, path, content) => {
    const root = await repository();
    await inspected(root);
    vi.useRealTimers();
    await write(root, path, content);
    expect((await inspected(root)).full).toBe(false);
    expect((await inspected(root)).full).toBe(false);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    expect((await inspected(root)).full).toBe(false);
    expect(await inspected(root)).toMatchObject({ full: false, groups: [] });
  });
});

describe("a path that a full scan has to judge", () => {
  const cases: [name: string, change: Change, earlier?: Change][] = [
    [
      "makes its folder a verified skill package",
      async (root) => {
        const uri = ".agents/skills/check";
        await write(root, `${uri}/lervo-skill.json`, await skillManifest(root, uri));
      },
    ],
    [
      "belongs to a verified skill package that goes",
      (root) => remove(root, ".agents/skills/check"),
      async (root) => {
        const uri = ".agents/skills/check";
        await write(root, `${uri}/lervo-skill.json`, await skillManifest(root, uri));
      },
    ],
    [
      "is one a document moved to",
      (root) => write(root, "docs/moved.md", "# Moved\n"),
      (root) => recordMove(root, PROJECT, "docs/first.md", "docs/moved.md"),
    ],
    [
      "brings more text than the budget has left",
      (root) => write(root, "src/long.ts", `// ${"x".repeat(39_000)}\n`),
      (root) => policyWith(root, /maxTotalBytes: \d+/u, "maxTotalBytes: 40000"),
    ],
  ];
  it.each(cases)("when it %s", async (_name, change, earlier) => {
    const root = await repository();
    await earlier?.(root);
    later();
    await inspected(root);
    expect((await inspected(root)).full).toBe(false);
    await change(root);
    later();
    expect((await inspected(root)).full).toBe(true);
  });

  it("when a generation recorded it", async () => {
    const root = await repository();
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root }),
      new Date(),
      () => undefined,
    );
    later();
    const { scan } = await inspected(root);
    const page = scan.generatedPathsLeftOut.at(-1)!;
    const text = await readFile(at(root, page), "utf8");
    await remove(root, page);
    later();
    expect((await inspected(root)).full).toBe(true);
    await write(root, page, text);
    later();
    expect((await inspected(root)).full).toBe(true);
    // A file beside the generated ones leaves them as they were.
    await write(root, `${page}.txt`, "Beside it.\n");
    later();
    expect((await inspected(root)).full).toBe(false);
    // Its folder was walked again, and the page is still none of the scan's files.
    await write(root, page, text);
    later();
    expect((await inspected(root)).full).toBe(false);
  });

  it("when it changes or goes while the scan follows it", async () => {
    const root = await repository();
    await inspected(root);
    await write(root, "src/came.ts", "export const came = 1;\n");
    later();
    const read = vi.mocked(readRepositoryFile).getMockImplementation()!;
    vi.mocked(readRepositoryFile).mockImplementationOnce(async (absolute, source) => {
      await write(root, "src/came.ts", "export const came = 2;\n");
      return read(absolute, source);
    });
    const { full, scan } = await inspected(root);
    expect(full).toBe(true);
    expect(scan.sources.find(({ path }) => path === "src/came.ts")?.content).toContain("2");
    // The folders are listed before the files are looked at.
    await write(root, "docs/beside.md", "# Beside\n");
    later();
    const everyStat = vi.spyOn(RepositoryScanObservations.prototype, "everyStat");
    everyStat.mockImplementationOnce(async function (this: RepositoryScanObservations, ...given) {
      await remove(root, "src/came.ts");
      return this.everyStat(...given);
    });
    expect((await inspected(root)).full).toBe(true);
    everyStat.mockRestore();
  });

  it("fails as a full scan does when it takes the identity of a document that moved", async () => {
    const root = await repository();
    await write(root, "docs/moved.md", "# Moved\n");
    await recordMove(root, PROJECT, "docs/first.md", "docs/moved.md");
    later();
    await inspected(root);
    await write(root, "docs/first.md", "# First again\n");
    later();
    const unsafe = { code: "knowledge_source_unsafe" };
    await expect(scanConfiguredKeepingFiles(root)).rejects.toMatchObject(unsafe);
  });

  it("fails as a full scan does when it is one more than the limit of files", async () => {
    const root = await repository();
    const { scan } = await inspected(root);
    const files = scan.sources.filter(({ origin }) => origin !== "git_revision_adapter").length;
    await policyWith(root, /maxFiles: \d+/u, `maxFiles: ${files + 1}`);
    later();
    await inspected(root);
    await write(root, "src/one.ts", CODE);
    later();
    const full = { code: "knowledge_source_limit_exceeded" };
    expect((await inspected(root)).full).toBe(false);
    await write(root, "src/two.ts", CODE);
    later();
    await expect(scanConfiguredKeepingFiles(root)).rejects.toMatchObject(full);
  });
});

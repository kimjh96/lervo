import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  lintRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  snapshotConfiguredKeepingFiles,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "../src/index.js";
import { GIT_REVISION_SOURCE_PATH, observeGitHeadRevision } from "../src/git-revision-source.js";
import { keptScanGroup } from "../src/kept-scan-group.js";
import { REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { queryPreparationBuild } from "../src/preparation-build.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { repositoryKnowledgePublicationSnapshotId } from "../src/publication-snapshot.js";
import { sourceWithoutText } from "../src/scan-snapshot-ids.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import { snapshotGroupOf } from "../src/snapshot-groups.js";
import { structuralPublicationHeader } from "../src/structural-publication-ownership.js";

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
vi.mock("../src/git-revision-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/git-revision-source.js")>();
  return { ...original, observeGitHeadRevision: vi.fn(original.observeGitHeadRevision) };
});
vi.mock("../src/preparation-build.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/preparation-build.js")>();
  return { ...original, queryPreparationBuild: vi.fn(original.queryPreparationBuild) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SKILL = ".agents/skills/check/SKILL.md";
const GENERATED_PAGE = "docs/knowledge/page.md";
const files: Record<string, string> = {
  "AGENTS.md": "# Agents\n\nRead `docs/guide.md` first.\n",
  "docs/guide.md": "# Guide\n\nSee `src/main.ts`.\n\n## More\n\nRest.\n",
  "docs/Zebra.md": "# Zebra\n",
  "docs/étude.md": "# Étude\n",
  "docs/specs/plan.md": "# Plan\n",
  [GENERATED_PAGE]: "# A person's page\n",
  [SKILL]: "---\nname: check\ndescription: Checks.\n---\n\n# Check\n",
  ".agents/skills/check/assets/logo.bin": "logo",
  "assets/image.png": "not really an image",
  "notes/ignored.txt": "Ignored only once a rule says so.\n",
  // Czech orders "ch" after "h", and the other two of these before it.
  "docs/ch.md": "# Ch\n",
  "docs/cz.md": "# Cz\n",
  "docs/h.md": "# H\n",
  "settings.json": '{ "value": 1, "other": { "deep": true } }\n',
  "src/main.ts": "export const answer = 42;\nexport function ask() {}\n",
  ...Object.fromEntries(
    Array.from({ length: 40 }, (_, at) => [
      `src/part-${at}.ts`,
      `export const part${at} = ${at};\n`,
    ]),
  ),
};

const git = (root: string, ...args: string[]) =>
  execFileSync("git", [
    ...["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid"],
    ...["-c", "core.hooksPath=/dev/null", ...args],
  ]);
const commit = (root: string) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", "state", "--allow-empty");
};
const write = async (root: string, path: string, content: string) => {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
};
/** Late enough for the stamps of what was just written to vouch for it. */
const later = () => vi.setSystemTime(Date.now() + 60_000);

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-following-scan-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_following" }));
  for (const [path, content] of Object.entries(files)) await write(root, path, content);
  await write(root, ".gitignore", ".lervo/state/\n");
  git(root, "init", "-q");
  commit(root);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  return root;
}

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

/** Everything a scan says, in the order and with the keys it says it, but for texts and ranges. */
const said = (scan: Scan) =>
  JSON.stringify([
    {
      ...scan,
      sources: scan.sources.map(sourceWithoutText),
      units: scan.units.map(({ unitId, unitVersionId, sourceId, unitKind }) => [
        ...[unitId, unitVersionId, sourceId, unitKind],
      ]),
    },
    repositoryKnowledgePublicationSnapshotId(scan),
  ]);

/** Scans as a command does, checks the scan against a full one, and tells what work it took. */
async function inspected(root: string) {
  for (const spy of [scanRepositoryKnowledgeFingerprinted, keptScanGroup, readRepositoryFile])
    vi.mocked(spy).mockClear();
  const { scan } = await scanConfiguredKeepingFiles(root);
  const work = {
    full: vi.mocked(scanRepositoryKnowledgeFingerprinted).mock.calls.length > 0,
    groups: vi
      .mocked(keptScanGroup)
      .mock.calls.map(([[source]]) => snapshotGroupOf(source!.path))
      .sort(),
    read: vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path),
  };
  const whole = await scanConfiguredRepositoryKnowledge(root);
  expect(said(scan)).toBe(said(whole.scan));
  const texts = new Map(whole.scan.sources.map(({ path, content }) => [path, content]));
  for (const { path, content, contentRetention } of scan.sources) {
    if (content !== undefined) expect([path, content]).toEqual([path, texts.get(path)]);
    else expect([path, contentRetention === "deferred"]).toEqual([path, texts.get(path) != null]);
  }
  // No file holds the revision, so no reader could take its text from the repository.
  const revision = scan.sources.find(({ path }) => path === GIT_REVISION_SOURCE_PATH);
  expect(revision?.content).toBe(texts.get(GIT_REVISION_SOURCE_PATH));
  return { ...work, scan };
}

const groupsOf = (...paths: string[]) => [...new Set(paths.map(snapshotGroupOf))].sort();

describe("a scan that follows the one an earlier command kept", () => {
  it("makes only the edited files' groups again and says what a full scan says", async () => {
    const root = await repository();
    expect((await inspected(root)).full).toBe(true);
    expect(await inspected(root)).toMatchObject({ full: false, groups: [] });
    for (const paths of [
      ["src/main.ts"],
      ["docs/guide.md"],
      ["docs/étude.md", "settings.json"],
      [SKILL],
    ]) {
      for (const [at, path] of paths.entries())
        await write(root, path, `${files[path]}${path.endsWith(".md") ? `\n# ${at}\n` : "\n"}`);
      later();
      const { full, groups, read } = await inspected(root);
      expect({ full, groups }).toEqual({ full: false, groups: groupsOf(...paths) });
      expect(read).toEqual(expect.arrayContaining(paths));
      expect(read.filter((path) => path.startsWith("src/part-"))).toEqual([]);
    }
  });

  it("says the same in a process of another locale, which follows it too", async () => {
    const root = await repository();
    const { scan } = await inspected(root);
    const { Collator } = Intl;
    const czech = new Collator("cs");
    expect(["docs/h.md", "docs/ch.md"].sort(czech.compare)).toEqual(["docs/h.md", "docs/ch.md"]);
    const compared = vi.spyOn(String.prototype, "localeCompare");
    compared.mockImplementation(function (this: string, other) {
      return czech.compare(String(this), other);
    });
    const collated = vi.spyOn(Intl, "Collator");
    collated.mockImplementation(function (locales, options) {
      return new Collator(locales ?? "cs", options);
    });
    try {
      const there = await inspected(root);
      expect(there.full).toBe(false);
      expect(said(there.scan)).toBe(said(scan));
      expect((await snapshotConfiguredKeepingFiles(root)).snapshotId).toBe(scan.snapshotId);
    } finally {
      compared.mockRestore();
      collated.mockRestore();
    }
  });

  it("follows an edit made just before it, whose stamp vouches for nothing yet", async () => {
    const root = await repository();
    await inspected(root);
    vi.useRealTimers();
    for (const answer of [43, 44, 45]) {
      await write(root, "src/main.ts", `export const answer = ${answer};\n`);
      const { full, scan } = await inspected(root);
      expect(full).toBe(false);
      const main = scan.sources.find(({ path }) => path === "src/main.ts");
      expect(main?.content).toContain(`${answer}`);
    }
  });

  it("follows a revision that moved with and without an edit", async () => {
    const root = await repository();
    await inspected(root);
    commit(root);
    expect(await inspected(root)).toMatchObject({
      full: false,
      groups: groupsOf(GIT_REVISION_SOURCE_PATH),
    });
    await write(root, "src/part-3.ts", "export const part3 = 4;\n");
    commit(root);
    later();
    expect(await inspected(root)).toMatchObject({
      full: false,
      groups: groupsOf(GIT_REVISION_SOURCE_PATH, "src/part-3.ts"),
    });
  });

  it("gives a lint and the inspection one kept scan", async () => {
    const root = await repository();
    const lint = () => lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    await lint();
    await write(root, "docs/guide.md", "# Guide\n\nSee `src/gone.ts`.\n");
    later();
    expect((await inspected(root)).full).toBe(false);
    await write(root, "src/main.ts", "export const answer = 2;\n");
    later();
    vi.mocked(scanRepositoryKnowledgeFingerprinted).mockClear();
    const linted = await lint();
    expect(scanRepositoryKnowledgeFingerprinted).not.toHaveBeenCalled();
    expect(linted).toEqual(await lintRepositoryKnowledge(root));
  });

  it("gives the snapshot command and the inspection one kept scan", async () => {
    const root = await repository();
    await snapshotConfiguredKeepingFiles(root);
    await write(root, "src/main.ts", "export const answer = 1;\n");
    later();
    const { full, scan } = await inspected(root);
    expect(full).toBe(false);
    vi.mocked(scanRepositoryKnowledgeFingerprinted).mockClear();
    const snapshot = await snapshotConfiguredKeepingFiles(root);
    expect(snapshot.snapshotId).toBe(scan.snapshotId);
    expect(await snapshot.stillHolds()).toBe(true);
    expect(scanRepositoryKnowledgeFingerprinted).not.toHaveBeenCalled();
  });
});

describe("a change that a full scan has to judge", () => {
  const cases: [name: string, change: (root: string) => Promise<unknown>][] = [
    ["a file is added", (root) => write(root, "src/added.ts", "export const added = 1;\n")],
    ["a file is removed", (root) => rm(resolve(root, "src/main.ts"))],
    [
      "a file is renamed",
      (root) => rename(resolve(root, "src/main.ts"), resolve(root, "src/named.ts")),
    ],
    ["a text becomes binary", (root) => write(root, "src/main.ts", "\0\0")],
    [
      "a resource of a skill changes",
      (root) => write(root, ".agents/skills/check/assets/logo.bin", "else"),
    ],
    ["a file that is only listed changes", (root) => write(root, "assets/image.png", "other")],
    [
      "a page takes the generated header",
      (root) => write(root, GENERATED_PAGE, `${structuralPublicationHeader}\n# Page\n`),
    ],
    [
      "Git ignores an untracked path",
      async (root) => {
        git(root, "rm", "-q", "--cached", "notes/ignored.txt");
        await write(root, ".gitignore", ".lervo/state/\nnotes/\n");
      },
    ],
    [
      "the policy excludes a folder",
      async (root) => {
        const policy = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
        const kept = await readFile(policy, "utf8");
        await writeFile(policy, kept.replace(/^exclude:$/mu, 'exclude:\n  - "src/**"'));
      },
    ],
    [
      "the texts no longer fit the budget",
      async (root) => {
        const policy = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
        const kept = await readFile(policy, "utf8");
        await writeFile(policy, kept.replace(/maxTotalBytes: \d+/u, "maxTotalBytes: 1200"));
      },
    ],
  ];
  it.each(cases)("is scanned in full when %s, and followed after that", async (_name, change) => {
    const root = await repository();
    await inspected(root);
    await change(root);
    later();
    const { full, scan } = await inspected(root);
    expect(full).toBe(true);
    // A scan that released a text for the budget is never kept.
    const released = scan.retention.observedOnly.count > 0;
    expect((await inspected(root)).full).toBe(released);
  });

  it("scans in full once the edited texts pass the budget", async () => {
    const root = await repository();
    const policy = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
    const kept = await readFile(policy, "utf8");
    await writeFile(policy, kept.replace(/maxTotalBytes: \d+/u, "maxTotalBytes: 40000"));
    later();
    await inspected(root);
    await write(root, "src/main.ts", `// ${"x".repeat(39_000)}\n`);
    later();
    const { full, scan } = await inspected(root);
    expect(full).toBe(true);
    expect(scan.retention.observedOnly.count).toBeGreaterThan(0);
  });

  it("scans in full with other code, and with evidence, which it never keeps", async () => {
    const root = await repository();
    await inspected(root);
    vi.mocked(queryPreparationBuild).mockResolvedValueOnce("sha256:other");
    expect((await inspected(root)).full).toBe(true);
    // The other code's scan took the place of this code's.
    expect((await inspected(root)).full).toBe(true);
    expect((await inspected(root)).full).toBe(false);
    const evidence = {
      path: "@event/evt_following_1",
      kind: "execution_event" as const,
      unitKind: "event" as const,
      classification: "ordinary" as const,
      origin: "execution_event_store" as const,
      adapter: "execution-event-page-v1",
      locator: "event:1",
      title: "Event",
      content: "One event.",
    };
    const options = { supplementalSources: [evidence] };
    const { scan } = await scanConfiguredKeepingFiles(root, options);
    const whole = await scanConfiguredRepositoryKnowledge(root, options);
    expect(said(scan)).toBe(said(whole.scan));
    expect(scan.sources.some(({ path }) => path === evidence.path)).toBe(true);
    expect((await inspected(root)).full).toBe(false);
  });

  it("scans in full when the revision or a file moves while it follows", async () => {
    const root = await repository();
    await inspected(root);
    await write(root, "src/main.ts", "export const answer = 50;\n");
    later();
    const observe = vi.mocked(observeGitHeadRevision).getMockImplementation()!;
    // The opening asks Git in another way, so the first call is the one at the scan's end.
    vi.mocked(observeGitHeadRevision).mockImplementationOnce(async (repositoryRoot) => {
      commit(root);
      return observe(repositoryRoot);
    });
    expect((await inspected(root)).full).toBe(true);
    await write(root, "src/main.ts", "export const answer = 51;\n");
    later();
    const read = vi.mocked(readRepositoryFile).getMockImplementation()!;
    vi.mocked(readRepositoryFile).mockImplementationOnce(async (absolute, source) => {
      await write(root, "src/main.ts", "export const answer = 52;\n");
      return read(absolute, source);
    });
    const { full, scan } = await inspected(root);
    expect(full).toBe(true);
    expect(scan.sources.find(({ path }) => path === "src/main.ts")?.content).toContain("52");
    expect((await inspected(root)).full).toBe(false);
    // An unchanged file whose text a plan reads may move after its stat too.
    vi.mocked(readRepositoryFile).mockImplementationOnce(async (absolute, source) => {
      await writeFile(absolute, (await readFile(absolute, "utf8")).toUpperCase());
      return read(absolute, source);
    });
    const moved = await inspected(root);
    expect(moved.full).toBe(true);
    expect(moved.read[0]).toBe(SKILL);
  });

  it("scans in full after a kept group was lost, and names no scan it could not store", async () => {
    const root = await repository();
    await inspected(root);
    const manifest = resolve(root, preparationCachePath("kept-scan"));
    await rm(manifest.replace(/\.cache$/u, ".shards"), { recursive: true });
    expect((await inspected(root)).full).toBe(true);
    await write(root, "src/main.ts", "export const answer = 60;\n");
    later();
    const shards = manifest.replace(/\.cache$/u, ".shards");
    await chmod(shards, 0o500);
    try {
      const { unstoredPreparationCaches } = await scanConfiguredKeepingFiles(root);
      expect(unstoredPreparationCaches.map(({ cache }) => cache)).toEqual(["kept-scan"]);
      // The kept scan of before the edit still stands, and the edit is followed from it again.
      expect((await inspected(root)).full).toBe(false);
    } finally {
      await chmod(shards, 0o700);
    }
  });
});

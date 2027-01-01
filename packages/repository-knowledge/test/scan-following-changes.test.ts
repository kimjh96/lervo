import { chmod, open, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { defaultDecisionTaxonomy } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { decisionTaxonomyPath } from "../src/decision-taxonomy-refresh.js";
import {
  lintRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  snapshotConfiguredKeepingFiles,
} from "../src/index.js";
import { GIT_REVISION_SOURCE_PATH, observeGitHeadRevision } from "../src/git-revision-source.js";
import { scanForLint } from "../src/lint-scan.js";
import { loadRepositoryKnowledgePolicy, REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { queryPreparationBuild } from "../src/preparation-build.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { recordedGeneratedKnowledgePaths } from "../src/recorded-generations.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import { structuralPublicationHeader } from "../src/structural-publication-ownership.js";
import {
  commit,
  files,
  GENERATED_PAGE,
  groupsOf,
  inspected,
  later,
  PROJECT,
  removeRepositories,
  repository,
  said,
  SKILL,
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
vi.mock("../src/git-revision-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/git-revision-source.js")>();
  return { ...original, observeGitHeadRevision: vi.fn(original.observeGitHeadRevision) };
});
vi.mock("../src/preparation-build.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/preparation-build.js")>();
  return { ...original, queryPreparationBuild: vi.fn(original.queryPreparationBuild) };
});

afterEach(removeRepositories);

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

  it("sees a write by a program that keeps the file open", async () => {
    const root = await repository();
    await inspected(root);
    // The file monitor of macOS tells such a write only once the file is closed.
    const held = await open(resolve(root, "docs/guide.md"), "a");
    try {
      await held.write("\n## Written while open\n");
      later();
      const { full, read } = await inspected(root);
      expect({ full, read }).toEqual({
        full: false,
        read: expect.arrayContaining(["docs/guide.md"]),
      });
    } finally {
      await held.close();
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

  it("keeps a full scan made just after an edit, and reads that file again", async () => {
    const root = await repository();
    // Past the racy window of every file of the repository but the one written now.
    vi.useRealTimers();
    await new Promise((resolved) => setTimeout(resolved, 2_100));
    await write(root, "src/main.ts", "export const answer = 43;\n");
    expect((await inspected(root)).full).toBe(true);
    // Unchanged, but its stamp could not say so.
    const again = await inspected(root);
    expect(again).toMatchObject({ full: false, groups: groupsOf("src/main.ts") });
    expect(again.read).toContain("src/main.ts");
    await write(root, "src/main.ts", "export const answer = 44;\n");
    const edited = await inspected(root);
    expect(edited.full).toBe(false);
    expect(edited.scan.sources.find(({ path }) => path === "src/main.ts")?.content).toContain("44");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    expect((await inspected(root)).full).toBe(false);
    const settled = await inspected(root);
    expect(settled).toMatchObject({ full: false, groups: [] });
    expect(settled.read).not.toContain("src/main.ts");
  });

  it("scans in full when more than one file in ten would be read again", async () => {
    const root = await repository();
    const { scan } = await inspected(root);
    const read = scan.sources.filter(
      ({ path, reason }) => path !== GIT_REVISION_SOURCE_PATH && reason !== "policy_excluded",
    );
    const share = Math.floor(read.length / 10);
    const came = 2;
    for (const [more, full] of [
      [0, false],
      [1, true],
    ] as const) {
      for (let at = 0; at < came; at += 1)
        await write(root, `src/came-${more}-${at}.ts`, `export const came${at} = ${more};\n`);
      for (let at = 0; at < share - came + more; at += 1)
        await write(root, `src/part-${at}.ts`, `export const part${at} = "again ${more}";\n`);
      later();
      expect((await inspected(root)).full).toBe(full);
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

  it("follows a moved document layout, and holds while that one stands (ADR-1209)", async () => {
    const root = await repository();
    await inspected(root);
    const layout = { ...defaultDecisionTaxonomy, decisionRoot: "manual/decisions" };
    await write(root, decisionTaxonomyPath, JSON.stringify(layout));
    later();
    expect((await inspected(root)).full).toBe(false);
    const { stillHolds } = await snapshotConfiguredKeepingFiles(root);
    expect(await stillHolds()).toBe(true);
    await write(root, decisionTaxonomyPath, JSON.stringify(defaultDecisionTaxonomy));
    expect(await stillHolds()).toBe(false);
  });
});

describe("a change that a full scan has to judge", () => {
  const cases: [name: string, change: (root: string) => Promise<unknown>][] = [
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
    const { scan } = await scanForLint(
      {
        repositoryRoot: root,
        projectId: PROJECT,
        policy: await loadRepositoryKnowledgePolicy(root),
        generatedPaths: await recordedGeneratedKnowledgePaths(root),
        ...options,
      },
      { store: new PreparationCacheStore(root, Date.now), derivations: undefined },
    );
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

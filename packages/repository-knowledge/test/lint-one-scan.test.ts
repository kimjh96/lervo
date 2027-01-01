import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
  measureProcessCost,
  scanCompleteConfiguredRepositoryKnowledge,
} from "../src/index.js";
import { leavesOutRecordedGenerations } from "../src/lint-scan.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...original, readRepositoryFile: vi.fn(original.readRepositoryFile) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const write = (root: string, path: string, content: string) =>
  writeFile(resolve(root, path), content);

/** Holds the clock, so that files written from now on stay too new for their stamps to prove. */
function stayInRacyWindow(): void {
  vi.setSystemTime(Date.now());
}

/** Moves the clock past the window in which a file's stamp cannot prove its reading. */
function passRacyWindow(): void {
  vi.setSystemTime(Date.now() + 60_000);
}

function commitAll(root: string, message: string): void {
  execFileSync("git", ["add", "-A"], { cwd: root });
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", [...identity, "commit", "-qm", message], { cwd: root });
}

/** A repository with generated documents, a broken link, and code. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lint-scan-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lintscan" }));
  await mkdir(resolve(root, "docs"));
  await mkdir(resolve(root, "src"));
  await write(root, "README.md", "# Product\n\n[Guide](docs/guide.md)\n");
  await write(root, "docs/guide.md", "# Guide\n\n[Gone](missing.md)\n");
  await write(root, "docs/other.md", "# Other\n\nSee `src/main.ts`.\n");
  await write(root, "src/main.ts", "export const answer = 42;\n");
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    async () => {},
  );
  commitAll(root, "docs: start");
  return root;
}

const reuse = { preparationCache: "reuse" } as const;

async function scansOf(run: () => Promise<unknown>): Promise<number> {
  const { cost } = await measureProcessCost(run);
  return Object.entries(cost.scopes)
    .filter(([name]) => name.split("/").at(-1) === "scan")
    .reduce((total, [, scope]) => total + scope.calls, 0);
}

describe("a scan that leaves generated documents out", () => {
  it("serves normalization only when it left out exactly what the manifests record", async () => {
    const root = await repository();
    const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
    expect(scan.generatedPathsLeftOut.length).toBeGreaterThan(0);
    expect(await leavesOutRecordedGenerations(root, scan)).toBe(true);
    const more = { ...scan, generatedPathsLeftOut: [...scan.generatedPathsLeftOut, "README.md"] };
    expect(await leavesOutRecordedGenerations(root, more)).toBe(false);
    const [recorded] = scan.generatedPathsLeftOut;
    const held = (reason?: "policy_excluded") => ({
      ...scan,
      sources: [
        ...scan.sources,
        { ...scan.sources[0]!, path: recorded!, ...(reason === undefined ? {} : { reason }) },
      ],
    });
    expect(await leavesOutRecordedGenerations(root, held())).toBe(false);
    expect(await leavesOutRecordedGenerations(root, held("policy_excluded"))).toBe(true);
  });
});

describe("one lint", () => {
  it("scans the repository once, and not at all once it can follow the kept scan", async () => {
    stayInRacyWindow();
    const root = await repository();
    expect(await scansOf(() => lintRepositoryKnowledge(root))).toBe(1);
    expect(await scansOf(() => lintRepositoryKnowledge(root, reuse))).toBe(1);
    expect(await scansOf(() => lintRepositoryKnowledge(root, reuse))).toBe(1);
    passRacyWindow();
    // The kept scan proves no file, too many to read again one by one, so this is full (ADR-1174).
    expect(await scansOf(() => lintRepositoryKnowledge(root, reuse))).toBe(1);
    expect(await scansOf(() => lintRepositoryKnowledge(root, reuse))).toBe(0);
  });

  it("answers from kept readings what a lint that reads everything answers", async () => {
    const root = await repository();
    passRacyWindow();
    const same = async () => {
      const kept = await lintRepositoryKnowledge(root, reuse);
      expect(kept).toEqual(await lintRepositoryKnowledge(root));
      return kept;
    };
    const first = await same();
    expect(first.issues.some(({ path }) => path === "docs/guide.md")).toBe(true);
    expect(await same()).toEqual(first);

    await write(root, "docs/guide.md", "# Guide\n\n[Other](other.md)\n");
    const repaired = await same();
    expect(repaired).not.toEqual(first);

    await write(root, "docs/added.md", "# Added\n\n[Gone](nowhere.md)\n");
    expect((await same()).issues.some(({ path }) => path === "docs/added.md")).toBe(true);
    commitAll(root, "docs: add");
    await same();

    await unlink(resolve(root, "docs/other.md"));
    await same();
    commitAll(root, "docs: remove");
    await same();
    await write(root, "src/main.ts", "export const other = 1;\n");
    await same();
  });

  it("does not read an unchanged file that is no document again", async () => {
    const root = await repository();
    passRacyWindow();
    await lintRepositoryKnowledge(root, reuse);
    const codeReads = async () => {
      vi.mocked(readRepositoryFile).mockClear();
      await lintRepositoryKnowledge(root, reuse);
      return vi
        .mocked(readRepositoryFile)
        .mock.calls.filter((call) => JSON.stringify(call).includes("src/main.ts")).length;
    };
    expect(await codeReads()).toBe(0);
    await write(root, "src/main.ts", "export const answer = 43;\n");
    expect(await codeReads()).toBe(1);
  });

  it("names a history it could not store and still answers", async () => {
    const root = await repository();
    const answer = await lintRepositoryKnowledge(root);
    const directory = dirname(resolve(root, preparationCachePath("file-reads")));
    await rm(directory, { recursive: true, force: true });
    await mkdir(dirname(directory), { recursive: true });
    await writeFile(directory, "not a directory\n");
    const { unstoredPreparationCaches, ...kept } = await lintRepositoryKnowledge(root, reuse);
    expect(kept).toEqual(answer);
    expect(unstoredPreparationCaches?.map(({ cache }) => cache)).toEqual(
      expect.arrayContaining(["file-reads", "author-histories", "document-revisions"]),
    );
    expect(await readFile(directory, "utf8")).toBe("not a directory\n");
  });
});

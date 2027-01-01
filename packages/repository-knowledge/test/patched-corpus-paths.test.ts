import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositoryKnowledgeQueryIndex } from "../src/index.js";
import { REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import * as queryPublications from "../src/query-publications.js";
import * as fileSource from "../src/scanner-file-source.js";
import * as storeReader from "../src/store-reader.js";
import type { StoredClaim } from "../src/store-reader.js";
import { structuralPublicationHeader } from "../src/structural-publication-ownership.js";
import { recordMove } from "./followed-scan-fixture.js";
import {
  answers,
  atLastChangeOf,
  code,
  commit,
  edit,
  forgetPreparations,
  indexes,
  keptWitness,
  pastRacyWindow,
  prepared,
  projectId,
  put,
  removeRepositories,
  repository,
  reused,
  runtime,
  witnessOfFullPreparation,
} from "./patched-corpus-fixture.js";

afterEach(removeRepositories);

const DERIVED = "docs/specifications/derived.md";
const CAME = "docs/specifications/came.md";
const README = "README.md";
const TEXT = "# Came\n\nOchrepatch that came.\n";
/** More than the policy lets one file have. */
const OVERSIZED = `# Large\n\n${"ochrepatch ".repeat(100_000)}`;
const BINARY = Buffer.from([0x23, 0x00, 0xff, 0xfe, 0x00]);

type Change = (root: string) => Promise<unknown>;

const at = (root: string, path: string) => resolve(root, path);
const move = (root: string, from: string, to: string) => rename(at(root, from), at(root, to));
const remove = (root: string, path: string) => rm(at(root, path), { recursive: true });

/** Prepares after a change, and checks the answers and all that was kept against a full one. */
async function patchedAsWhole(root: string) {
  pastRacyWindow();
  const after = await prepared(root);
  expect(after.scans).toBe(0);
  expect(after.results).toEqual(after.expected);
  const { stored, scanned } = await indexes(root);
  expect(stored).toEqual(scanned);
  const kept = await keptWitness(root);
  // The same corpus is answered from what the patch kept, without another look at any file.
  const again = await reused(root);
  expect(again).toEqual({ scans: 0, results: after.expected });
  return { ...after, kept };
}

/** The hit of the document at `path` in any of the answers. */
function hitOf({ results }: Awaited<ReturnType<typeof reused>>, path: string) {
  return results.flatMap(({ hits }) => hits).find((hit) => hit.path === path);
}

describe("a corpus follows the files that came and went (ADR-1185)", () => {
  const changes: [name: string, change: Change, earlier?: Change][] = [
    ["a document comes", (root) => put(root, CAME, TEXT)],
    ["a code file comes", (root) => put(root, "src/came.ts", "export const ochrepatch = 1;\n")],
    [
      "the first and the last document of the scan come, and one between",
      async (root) => {
        await put(root, "!first.md", TEXT);
        await put(root, "docs/specifications/middle.md", TEXT);
        await put(root, "zzz/last.md", TEXT);
      },
    ],
    [
      "a folder of documents comes",
      async (root) => {
        await put(root, "docs/new/one/a.md", TEXT);
        await put(root, "docs/new/b.md", TEXT);
      },
    ],
    ["a registered document goes", (root) => remove(root, runtime)],
    ["a document without a registration goes", (root) => remove(root, DERIVED)],
    ["a code file goes", (root) => remove(root, code)],
    ["a registered document is renamed", (root) => move(root, runtime, CAME)],
    ["a document without a registration is renamed", (root) => move(root, DERIVED, CAME)],
    ["a folder of documents goes", (root) => remove(root, "docs/specifications")],
    ["a folder of documents is renamed", (root) => move(root, "docs/specifications", "docs/other")],
    [
      "a registered document comes back",
      (root) => put(root, runtime, TEXT),
      (root) => remove(root, runtime),
    ],
    [
      "a registered document comes back with its folder",
      (root) => put(root, runtime, TEXT),
      (root) => remove(root, "docs/specifications"),
    ],
    [
      "files come, go, and are edited at once",
      async (root) => {
        await put(root, CAME, TEXT);
        await remove(root, DERIVED);
        await edit(root, runtime, (text) => `${text}\n## Ochrepatch later\n`);
        await edit(root, README, (text) => `${text}\nOchrepatch again.\n`);
      },
    ],
    ["a document that is too large comes", (root) => put(root, CAME, OVERSIZED)],
    [
      "a document that is too large goes",
      (root) => remove(root, CAME),
      (root) => put(root, CAME, OVERSIZED),
    ],
    [
      "seven documents that are no text come",
      async (root) => {
        await mkdir(at(root, "docs/raw"));
        for (let number = 0; number < 7; number++)
          await writeFile(at(root, `docs/raw/${number}.md`), BINARY);
      },
    ],
    [
      "a document that is no text gives its place to one that is",
      async (root) => {
        await remove(root, CAME);
        await put(root, "docs/specifications/came.md/inside.md", TEXT);
      },
      (root) => writeFile(at(root, CAME), BINARY),
    ],
    [
      "a document whose name keeps it from being read comes",
      (root) => put(root, "docs/api-credential.md", TEXT),
    ],
    [
      "a link takes the place of a registered document",
      async (root) => {
        await remove(root, runtime);
        await symlink(at(root, README), at(root, runtime));
      },
    ],
    [
      "a registered document takes the place of a link",
      async (root) => {
        await remove(root, runtime);
        await put(root, runtime, TEXT);
      },
      async (root) => {
        await remove(root, runtime);
        await symlink(at(root, README), at(root, runtime));
      },
    ],
    [
      "a page that Lervo generated comes",
      (root) =>
        put(root, "docs/knowledge/generated.md", `${structuralPublicationHeader}\n# Page\n`),
    ],
    ["a page that a person wrote comes", (root) => put(root, "docs/knowledge/own.md", TEXT)],
    ["a skill comes", (root) => put(root, ".agents/skills/ochrepatch/SKILL.md", "Ochrepatch.\n")],
  ];

  it.each(changes)("when %s, without a scan", async (_name, change, earlier) => {
    const root = await repository();
    await earlier?.(root);
    pastRacyWindow();
    expect((await prepared(root)).scans).toBe(1);
    await change(root);
    const { kept } = await patchedAsWhole(root);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
  });

  it("follows one change after another from what each patch kept", async () => {
    const root = await repository();
    const original = await readFile(at(root, runtime), "utf8");
    pastRacyWindow();
    const first = await prepared(root);
    const steps: Change[] = [
      () => put(root, CAME, TEXT),
      () => remove(root, runtime),
      () => edit(root, CAME, (text) => text.replace("# Came", "# Ochrepatch came")),
      () => move(root, CAME, "docs/moved.md"),
      () => remove(root, "docs/specifications"),
      () => put(root, runtime, original),
      () => put(root, DERIVED, "# Derived\n\nOchrepatch unregistered.\n"),
      () => remove(root, "docs/moved.md"),
    ];
    let last = first;
    for (const step of steps) {
      await step(root);
      last = await patchedAsWhole(root);
    }
    // Every file has the bytes it began with, so the answers are the first ones.
    expect(last.results).toEqual(first.results);
    expect(await keptWitness(root)).toEqual(await witnessOfFullPreparation(root));
  });

  it("gives a registered document that comes back its claims and what it cites", async () => {
    const root = await repository();
    pastRacyWindow();
    const { conceptId } = hitOf(await prepared(root), runtime)!;
    await put(root, DERIVED, "# Derived\n\nNothing else.\n");
    vi.spyOn(storeReader, "loadStoredClaims").mockResolvedValue([
      {
        file: ".lervo/knowledge/claims/claim_kept.yaml",
        value: {
          claimId: "claim_kept",
          conceptId,
          statement: "Ochrepatch is observable.",
          evidenceUnitVersionIds: [],
        } as unknown as StoredClaim,
      },
    ]);
    const original = await readFile(at(root, runtime), "utf8");
    await remove(root, runtime);
    await forgetPreparations(root);
    pastRacyWindow();
    // This full preparation found the document gone, so it kept no judgment of it.
    expect(hitOf(await prepared(root), runtime)).toBeUndefined();
    await put(root, runtime, original);
    const back = await patchedAsWhole(root);
    expect(hitOf(back, runtime)).toMatchObject({ conceptId, assurance: "human_reviewed" });
  });

  it("still searches a registered document that Git ignores now, and no other", async () => {
    const root = await repository();
    // Git ignores nothing that it already has, so none of the files is committed.
    await promisify(execFile)("git", ["init", "-q"], { cwd: root });
    const rules = await readFile(at(root, ".gitignore"), "utf8");
    pastRacyWindow();
    await prepared(root);
    await put(root, ".gitignore", `${rules}docs/specifications/\n`);
    const ignored = await patchedAsWhole(root);
    expect(hitOf(ignored, runtime)).toMatchObject({ freshness: "stale" });
    expect(hitOf(ignored, DERIVED)).toBeUndefined();
    // Beyond the walk, only its own observation tells that it changed, and not at once.
    const kept = await keptWitness(root);
    await edit(root, runtime, (text) => `${text}\nOchrepatch just now.\n`);
    await atLastChangeOf(root, runtime);
    const racy = await prepared(root);
    expect(racy.scans).toBe(0);
    expect(racy.results).toEqual(racy.expected);
    expect(await keptWitness(root)).toEqual(kept);
    await edit(root, runtime, (text) => `${text}\nOchrepatch beyond the walk.\n`);
    const edited = await patchedAsWhole(root);
    expect(hitOf(edited, runtime)?.contentHash).not.toBe(hitOf(ignored, runtime)?.contentHash);
    await remove(root, runtime);
    expect(hitOf(await patchedAsWhole(root), runtime)).toBeUndefined();
    await put(root, ".gitignore", rules);
    await patchedAsWhole(root);
  });

  it("follows a commit of files that came and went", async () => {
    const root = await repository({ git: true });
    pastRacyWindow();
    await prepared(root);
    await put(root, CAME, TEXT);
    await remove(root, DERIVED);
    await commit(root, "test: paths");
    await patchedAsWhole(root);
  });

  it("keeps the corpus it patched while the stamp of a new file proves nothing", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const before = await keptWitness(root);
    await put(root, CAME, TEXT);
    await atLastChangeOf(root, CAME);
    const racy = await prepared(root);
    expect(racy.scans).toBe(0);
    expect(racy.results).toEqual(racy.expected);
    expect(await keptWitness(root)).toEqual(before);
    await patchedAsWhole(root);
  });

  it("reads each new file once across queries that stop", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    const paths = Array.from({ length: 5 }, (_, number) => `src/new/file-${number}.ts`);
    for (const path of paths) await put(root, path, "export const ochrepatch = 1;\n");
    pastRacyWindow();
    const read: string[] = [];
    const { readRepositoryFile } = fileSource;
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    for (let stop = 0; stop < 2; stop++) {
      const controller = new AbortController();
      let finished = 0;
      reads.mockImplementation(async (...asked) => {
        read.push(asked[1].path);
        if (++finished === 2) controller.abort();
        return readRepositoryFile(...asked);
      });
      const stopped = { repositoryRoot: root, signal: controller.signal };
      await expect(RepositoryKnowledgeQueryIndex.prepare(stopped)).rejects.toMatchObject({
        name: "AbortError",
      });
    }
    reads.mockImplementation((...asked) => {
      read.push(asked[1].path);
      return readRepositoryFile(...asked);
    });
    const { results, scans } = await reused(root);
    reads.mockRestore();
    expect(scans).toBe(0);
    expect(read.sort()).toEqual(paths);
    expect(results).toEqual(await answers(root, "disabled"));
  });

  it("keeps no reading of a new file whose stamp proves nothing yet", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    await put(root, CAME, TEXT);
    await atLastChangeOf(root, CAME);
    const controller = new AbortController();
    const { readRepositoryFile } = fileSource;
    vi.spyOn(fileSource, "readRepositoryFile").mockImplementationOnce((...asked) => {
      controller.abort();
      return readRepositoryFile(...asked);
    });
    const stopped = { repositoryRoot: root, signal: controller.signal };
    await expect(RepositoryKnowledgeQueryIndex.prepare(stopped)).rejects.toMatchObject({
      name: "AbortError",
    });
    const readings = await new PreparationCacheStore(root, () => Date.now()).read("patch-readings");
    expect(readings?.entries ?? []).toEqual([]);
  });

  it("reads no file that did not change", async () => {
    const root = await repository();
    pastRacyWindow();
    await answers(root, "reuse");
    await put(root, CAME, TEXT);
    await remove(root, DERIVED);
    pastRacyWindow();
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    expect((await reused(root)).scans).toBe(0);
    expect(reads.mock.calls.map(([, source]) => source.path)).toEqual([CAME]);
  });

  describe("and is prepared from the whole repository", () => {
    const whole: [name: string, change: Change, earlier?: Change][] = [
      [
        "a path comes that a move of a document names",
        (root) => put(root, "docs/specifications/before.md", TEXT),
        (root) => recordMove(root, projectId, "docs/specifications/before.md", CAME),
      ],
      [
        "the new text takes the repository over the policy's total",
        (root) => put(root, CAME, `# Came\n\n${"x".repeat(5_000)}\n`),
        (root) =>
          edit(root, REPOSITORY_KNOWLEDGE_POLICY_PATH, (text) =>
            text.replace(/maxTotalBytes: \d+/u, "maxTotalBytes: 5000"),
          ),
      ],
      [
        "stored knowledge moved too",
        async (root) => {
          await put(root, CAME, TEXT);
          await edit(root, REPOSITORY_KNOWLEDGE_POLICY_PATH, (text) => `${text}# A remark.\n`);
        },
      ],
      [
        "a document goes whose identity a registration at another path has",
        (root) => remove(root, CAME),
        async (root) => {
          await move(root, runtime, CAME);
          await recordMove(root, projectId, runtime, CAME);
        },
      ],
      [
        "a document comes whose identity a registration at another path has",
        (root) => put(root, runtime, TEXT),
        async (root) => {
          await remove(root, runtime);
          const concepts = await storeReader.loadStoredConcepts(root);
          const { file } = concepts.find(({ value }) => value?.path === runtime)!;
          await edit(root, file, (text) => text.replace(runtime, "docs/specifications/other.md"));
        },
      ],
    ];
    it.each(whole)("when %s", async (_name, change, earlier) => {
      const root = await repository();
      await earlier?.(root);
      pastRacyWindow();
      await prepared(root);
      await change(root);
      pastRacyWindow();
      const after = await prepared(root);
      expect(after.scans).toBe(1);
      expect(after.results).toEqual(after.expected);
    });

    it("when more files come than the policy allows, which it refuses", async () => {
      const root = await repository();
      await edit(root, REPOSITORY_KNOWLEDGE_POLICY_PATH, (text) =>
        text.replace(/maxFiles: \d+/u, "maxFiles: 100"),
      );
      pastRacyWindow();
      await prepared(root);
      for (let number = 0; number < 100; number++)
        await put(root, `src/more/${number}.ts`, "export {};\n");
      const refusal = await answers(root, "disabled").catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(Error);
      await expect(answers(root, "reuse")).rejects.toEqual(refusal);
    });

    it("when a new document could not be read, which it reports", async () => {
      const root = await repository();
      pastRacyWindow();
      await prepared(root);
      await put(root, CAME, TEXT);
      pastRacyWindow();
      const read = queryPublications.readKnowledgeQueryPublications;
      vi.spyOn(queryPublications, "readKnowledgeQueryPublications").mockImplementation(
        async (...asked) => {
          await chmod(at(root, CAME), 0);
          return read(...asked).finally(() => chmod(at(root, CAME), 0o644));
        },
      );
      const after = await reused(root);
      expect(after.scans).toBe(1);
      expect(after.results[0]!.unsearchedDocuments).toEqual([
        { reason: "unreadable", count: 1, paths: [CAME] },
      ]);
    });
  });
});

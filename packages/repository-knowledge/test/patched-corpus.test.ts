import { execFile } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { KeptScanIndex } from "../src/kept-scan-index.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";
import * as fileSource from "../src/scanner-file-source.js";
import * as scanner from "../src/scanner.js";
import * as storeReader from "../src/store-reader.js";
import type { StoredClaim } from "../src/store-reader.js";
import type { PreparationCacheName } from "../src/types.js";

const run = promisify(execFile);
const projectId = "prj_patchedcorpus";
const runtime = "docs/specifications/runtime.md";
const code = "src/clock.ts";
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Moves the clock the preparation reads past the racy window, so that stamps vouch for bytes. */
function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + 5_000);
}

async function put(root: string, path: string, text: string) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

async function commit(root: string, message: string) {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  await run("git", ["add", "-A"], { cwd: root });
  await run("git", [...identity, "commit", "-q", "--no-verify", "-m", message], { cwd: root });
}

/** A repository with registered documents, one no concept file registers, code, and a commit. */
async function repository(options: { git?: boolean } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-patched-corpus-"));
  roots.push(root);
  if (options.git === true) await run("git", ["init", "-q"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId }));
  await put(root, "README.md", "# Repository\n\nOchrepatch readiness.\n");
  await put(root, runtime, "# Runtime\n\nKeep ochrepatch observable.\n\n## Limits\n\nNone.\n");
  await put(root, code, "export function tick(): number {\n  return 1;\n}\n");
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  await put(root, "docs/specifications/derived.md", "# Derived\n\nOchrepatch unregistered.\n");
  if (options.git === true) await commit(root, "test: first");
  return root;
}

const queries = ["ochrepatch", "runtime observable", "knowledge index", "clock tick"];

async function answers(root: string, preparationCache: "reuse" | "disabled") {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: root,
    preparationCache,
  });
  return queries.map((query) => index.query({ query, limit: 50 }));
}

/**
 * Prepares with reuse and reports how many times it scanned the repository, beside the answers a
 * preparation without any cache gives. The answers name the snapshot and the impact report.
 */
async function prepared(root: string) {
  const scan = vi.spyOn(scanner, "scanRepositoryKnowledgeFingerprinted");
  scan.mockClear();
  const results = await answers(root, "reuse");
  const scans = scan.mock.calls.length;
  scan.mockRestore();
  return { results, scans, expected: await answers(root, "disabled") };
}

/** The stored scan index beside the one a scan of the repository as it is now makes. */
async function indexes(root: string) {
  const scan = await scanner.scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
    generatedPaths: await generatedKnowledgePaths(root),
  });
  const index = KeptScanIndex.of(scan)!;
  const plain = (columns: unknown) =>
    Object.fromEntries(
      Object.entries(columns as Record<string, unknown>).map(([name, value]) => [
        name,
        ArrayBuffer.isView(value) ? Array.from(value as unknown as Uint8Array) : value,
      ]),
    );
  const stored = await new PreparationCacheStore(root, () => Date.now()).read("scan-index");
  return {
    stored: plain((stored!.header as { columns: unknown }).columns),
    scanned: plain((index.projection().header as { columns: unknown }).columns),
  };
}

async function edit(root: string, path: string, change: (text: string) => string) {
  const file = resolve(root, path);
  await writeFile(file, change(await readFile(file, "utf8")));
}

describe("patched corpus (ADR-0990)", () => {
  it.each([
    {
      change: "a registered document",
      apply: (root: string) => appendFile(resolve(root, runtime), "\nOchrepatch moved.\n"),
    },
    {
      change: "a registered document that gains sections and a new title",
      apply: (root: string) =>
        edit(root, runtime, (text) => `${text.replace("# Runtime", "# Engine")}\n## A\n\n## B\n`),
    },
    {
      change: "a registered document that loses sections",
      apply: (root: string) => put(root, runtime, "Ochrepatch only.\n"),
    },
    {
      change: "a document emptied of its text",
      apply: (root: string) => put(root, "README.md", ""),
    },
    {
      change: "a document no concept file registers",
      apply: (root: string) =>
        edit(root, "docs/specifications/derived.md", (text) =>
          text.replace("# Derived", "# Ochrepatch deduced"),
        ),
    },
    {
      change: "a code file",
      apply: (root: string) =>
        appendFile(resolve(root, code), "\nexport function tock(): number {\n  return 2;\n}\n"),
    },
    {
      change: "several files at once",
      apply: async (root: string) => {
        await appendFile(resolve(root, "README.md"), "\nOchrepatch again.\n");
        await appendFile(resolve(root, runtime), "\n## Later\n\nOchrepatch.\n");
        await put(root, code, "export const nothing = 0;\n");
      },
    },
    {
      change: "a file whose stamp moved and whose bytes did not",
      apply: (root: string) => utimes(resolve(root, runtime), new Date(0), new Date(0)),
    },
  ])("answers as a full preparation after $change, without a scan", async ({ apply }) => {
    const root = await repository();
    pastRacyWindow();
    expect((await prepared(root)).scans).toBe(1);
    await apply(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
    const again = await prepared(root);
    expect(again.scans).toBe(0);
    expect(again.results).toEqual(after.expected);
  });

  it("patches what it patched before, edit after edit", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    // The registered document's own text comes back last, and with it what its concept cites.
    const original = await readFile(resolve(root, runtime), "utf8");
    for (const text of ["# One\n\nOchrepatch.\n", "# Two\n\n## Two\n\n## Three\n", original]) {
      await put(root, runtime, text);
      pastRacyWindow();
      const after = await prepared(root);
      expect(after.scans).toBe(0);
      expect(after.results).toEqual(after.expected);
    }
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
  });

  it("follows a commit that moves the revision and changes no file", async () => {
    const root = await repository({ git: true });
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch committed.\n");
    pastRacyWindow();
    expect((await prepared(root)).scans).toBe(0);
    await commit(root, "test: second");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    const { stored, scanned } = await indexes(root);
    expect(stored).toEqual(scanned);
  });

  it("judges again a document that did not move but whose claim cites an edited file", async () => {
    const root = await repository();
    const scan = await scanner.scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: await loadRepositoryKnowledgePolicy(root),
      generatedPaths: await generatedKnowledgePaths(root),
    });
    const source = scan.sources.find(({ path }) => path === code)!;
    const unit = scan.units.find(
      ({ sourceId, unitKind }) => sourceId === source.sourceId && unitKind === "file",
    )!;
    const readme = (await answers(root, "disabled"))[0]!.hits.find(
      ({ path }) => path === "README.md",
    )!;
    vi.spyOn(storeReader, "loadStoredClaims").mockResolvedValue([
      {
        file: ".lervo/knowledge/claims/claim_cited.json",
        value: {
          claimId: "claim_cited",
          conceptId: readme.conceptId,
          evidenceUnitVersionIds: [unit.unitVersionId],
          evidenceUnitIds: [unit.unitId],
        } as StoredClaim,
      },
    ]);
    const freshness = (results: Awaited<ReturnType<typeof answers>>) =>
      results[0]!.hits.find(({ path }) => path === "README.md")?.freshness;
    pastRacyWindow();
    expect(freshness((await prepared(root)).results)).toBe("current");
    const original = await readFile(resolve(root, code), "utf8");
    await appendFile(resolve(root, code), "\n// moved\n");
    pastRacyWindow();
    const moved = await prepared(root);
    expect(moved.scans).toBe(0);
    expect(freshness(moved.results)).not.toBe("current");
    expect(moved.results).toEqual(moved.expected);
    await writeFile(resolve(root, code), original);
    pastRacyWindow();
    const restored = await prepared(root);
    expect(restored.scans).toBe(0);
    expect(freshness(restored.results)).toBe("current");
    expect(restored.results).toEqual(restored.expected);
  });

  it("keeps the corpus it patched when the edit is too recent for its stamp to vouch for", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const file = resolve(root, runtime);
    await appendFile(file, "\nOchrepatch racy.\n");
    const { ctimeNs } = await stat(file, { bigint: true });
    vi.setSystemTime(Number(ctimeNs / 1_000_000n) + 1_999);
    const racy = await prepared(root);
    expect(racy.scans).toBe(0);
    expect(racy.results).toEqual(racy.expected);
    // The same size and stamp may hide other bytes, so nothing of this reading was kept.
    const names: PreparationCacheName[] = [];
    const store = PreparationCacheStore.prototype as unknown as {
      writeOne(name: PreparationCacheName, projection: unknown): Promise<unknown>;
    };
    const writeOne = store.writeOne;
    vi.spyOn(store, "writeOne").mockImplementation(function (this: unknown, name, projection) {
      names.push(name);
      return writeOne.call(this, name, projection);
    });
    await answers(root, "reuse");
    expect(names.filter((name) => name !== "ranker")).toEqual([]);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(0);
    expect(after.results).toEqual(after.expected);
    expect(names).toContain("corpus-witness");
  });

  it.each([
    {
      change: "a new file",
      apply: (root: string) => put(root, "docs/specifications/new.md", "# New\n\nOchrepatch.\n"),
    },
    {
      change: "a removed file",
      apply: (root: string) => rm(resolve(root, runtime)),
    },
    {
      change: "a renamed file",
      apply: (root: string) =>
        rename(resolve(root, runtime), resolve(root, "docs/specifications/engine.md")),
    },
    {
      change: "a file that grew past the policy's byte limit",
      apply: (root: string) => put(root, runtime, `# Runtime\n\n${"ochrepatch ".repeat(100_000)}`),
    },
    {
      change: "a file that is no longer text",
      apply: (root: string) =>
        writeFile(resolve(root, runtime), Buffer.from([0x23, 0x00, 0xff, 0xfe, 0x00])),
    },
    {
      change: "a lost scan index",
      apply: async (root: string) => {
        await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
        await rm(
          resolve(root, ".lervo/state/knowledge/indexes/query-preparation/scan-index.cache"),
        );
      },
    },
  ])("prepares from the whole repository after $change", async ({ apply }) => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await apply(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans once a file that was not text becomes text", async () => {
    const root = await repository();
    await writeFile(resolve(root, runtime), Buffer.from([0x23, 0x00, 0xff, 0xfe, 0x00]));
    pastRacyWindow();
    await prepared(root);
    await put(root, runtime, "# Runtime\n\nOchrepatch is text.\n");
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when the edit takes the text over the policy's total", async () => {
    const root = await repository();
    const policy = resolve(root, ".lervo/knowledge/policy.yaml");
    const text = await readFile(policy, "utf8");
    const { sources } = await scanner.scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: await loadRepositoryKnowledgePolicy(root),
      generatedPaths: await generatedKnowledgePaths(root),
    });
    const held = sources
      .filter(({ status, contentHash }) => status === "included" && contentHash !== null)
      .reduce((total, { byteCount }) => total + byteCount, 0);
    await writeFile(policy, text.replace(/maxTotalBytes: \d+/u, `maxTotalBytes: ${held + 200}`));
    pastRacyWindow();
    expect((await prepared(root)).results[0]!.coverage).toBe("complete");
    await appendFile(resolve(root, runtime), "x".repeat(1_000));
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file changes again while the patch reads it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch first.\n");
    pastRacyWindow();
    const read = fileSource.readRepositoryFile;
    vi.spyOn(fileSource, "readRepositoryFile").mockImplementationOnce(async (...input) => {
      await appendFile(resolve(root, runtime), "\nOchrepatch second.\n");
      return read(...input);
    });
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("scans when a file goes away while the patch reads it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
    pastRacyWindow();
    vi.spyOn(fileSource, "readRepositoryFile").mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "ENOENT" }),
    );
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("reports a defect of the patch instead of hiding it behind a full preparation", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    await appendFile(resolve(root, runtime), "\nOchrepatch.\n");
    pastRacyWindow();
    vi.spyOn(KeptScanIndex, "restored").mockImplementation(() => {
      throw new TypeError("patch defect");
    });
    await expect(answers(root, "reuse")).rejects.toThrow("patch defect");
  });
});

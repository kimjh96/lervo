// A repository whose prepared query corpus is patched, and the answers a patch is compared with.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { deserialize, serialize } from "node:v8";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { KeptScanIndex } from "../src/kept-scan-index.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { PREPARATION_CACHE_DIRECTORY } from "../src/preparation-cache-file.js";
import { PreparationCacheStore } from "../src/preparation-cache-shards.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";
import * as scanner from "../src/scanner.js";
import type { KeyedPreparationProjection } from "../src/types.js";

const run = promisify(execFile);
export const projectId = "prj_patchedcorpus";
export const runtime = "docs/specifications/runtime.md";
export const code = "src/clock.ts";
const roots: string[] = [];

/** For `afterEach` of every test file that makes a repository. */
export async function removeRepositories(): Promise<void> {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

/** Longer than the window in which a stamp proves nothing (`src/file-stamp.ts`). */
const BEYOND_RACY_WINDOW_MILLISECONDS = 5_000;

/** Moves the clock the preparation reads past the racy window, so that stamps vouch for bytes. */
export function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + BEYOND_RACY_WINDOW_MILLISECONDS);
}

/** Moves that clock to the moment this file last changed, when its stamp proves nothing. */
export async function atLastChangeOf(root: string, path: string) {
  const { ctimeMs } = await stat(resolve(root, path));
  vi.setSystemTime(ctimeMs);
}

export async function put(root: string, path: string, text: string | Buffer) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

export async function commit(root: string, message: string) {
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  await run("git", ["add", "-A"], { cwd: root });
  await run("git", [...identity, "commit", "-q", "--no-verify", "-m", message], { cwd: root });
}

/** A repository with registered documents, one no concept file registers, code, and a commit. */
export async function repository(options: { git?: boolean } = {}) {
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

export async function answers(root: string, preparationCache: "reuse" | "disabled") {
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
export async function prepared(root: string) {
  return { ...(await reused(root)), expected: await answers(root, "disabled") };
}

/** The answers of one preparation with reuse, and how many times it scanned the repository. */
export async function reused(root: string) {
  const scan = vi.spyOn(scanner, "scanRepositoryKnowledgeFingerprinted");
  scan.mockClear();
  const results = await answers(root, "reuse");
  const scans = scan.mock.calls.length;
  scan.mockRestore();
  return { results, scans };
}

/** The stored scan index beside the one a scan of the repository as it is now makes. */
export async function indexes(root: string) {
  const scan = await scanner.scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
    generatedPaths: await generatedKnowledgePaths(root),
  });
  const index = KeptScanIndex.of(scan)!;
  const plain = (projection: KeyedPreparationProjection | null) => ({
    snapshotId: KeptScanIndex.restored(projection, scan.snapshotId)?.snapshotId,
    header: projection?.header,
    entries: [...(projection?.entries ?? [])]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      // A stored column comes back as another typed array over the same bytes.
      .map(([key, group]) => [key, deserialize(serialize(group))]),
  });
  return {
    stored: plain(await new PreparationCacheStore(root, () => Date.now()).read("scan-index")),
    scanned: plain(index.projection()),
  };
}

export async function edit(root: string, path: string, change: (text: string) => string) {
  const file = resolve(root, path);
  await writeFile(file, change(await readFile(file, "utf8")));
}

/** Everything the stored corpus says it was made of and from, in one order. */
export async function keptWitness(root: string) {
  const stored = await new PreparationCacheStore(root, () => Date.now()).read("corpus-witness");
  if (stored === null) return null;
  const header = stored.header as Record<"corpus" | "entries" | "reads", unknown> & {
    fingerprint: Record<"directories" | "files" | "nestedWorkingTrees", unknown[]>;
    scanned: Record<"unfollowed" | "unsearched", unknown[]>;
  };
  const sorted = (values: readonly unknown[]) =>
    values.map((value) => JSON.stringify(value)).sort();
  const { fingerprint, scanned } = header;
  return {
    ...header,
    fingerprint: {
      ...fingerprint,
      directories: sorted(fingerprint.directories),
      files: sorted(fingerprint.files),
      nestedWorkingTrees: sorted(fingerprint.nestedWorkingTrees),
    },
    scanned: {
      ...scanned,
      unfollowed: sorted(scanned.unfollowed),
      unsearched: sorted(scanned.unsearched),
    },
  };
}

/** Removes everything that preparations kept, so the next one is a full one. */
export const forgetPreparations = (root: string) =>
  rm(resolve(root, PREPARATION_CACHE_DIRECTORY), { recursive: true });

/** What a full preparation with nothing kept before it keeps of the repository as it is now. */
export async function witnessOfFullPreparation(root: string) {
  await forgetPreparations(root);
  await reused(root);
  return keptWitness(root);
}

/**
 * Prepares after a change, and checks the answers and all that was kept against a preparation of
 * the whole repository.
 */
export async function patchedAsWhole(root: string) {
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

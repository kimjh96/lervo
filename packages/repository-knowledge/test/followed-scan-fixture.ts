// A repository whose scan is followed, and what a followed scan has to say and may do. A test file that
// uses `inspected` mocks the modules it counts the work of with spies of the original functions.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect, vi } from "vitest";

import { GIT_REVISION_SOURCE_PATH } from "../src/git-revision-source.js";
import {
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "../src/index.js";
import { sha256, stableId } from "../src/integrity.js";
import { keptScanGroup } from "../src/kept-scan-group.js";
import { repositoryKnowledgePublicationSnapshotId } from "../src/publication-snapshot.js";
import { sourceWithoutText } from "../src/scan-snapshot-ids.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import { snapshotGroupOf } from "../src/snapshot-groups.js";
import { createDocumentMoveLineage } from "../src/source-lineage.js";

const roots: string[] = [];

/** For `afterEach` of every test file that makes a repository. */
export async function removeRepositories(): Promise<void> {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

export const PROJECT = "prj_following";
export const SKILL = ".agents/skills/check/SKILL.md";
export const GENERATED_PAGE = "docs/knowledge/page.md";
export const files: Record<string, string> = {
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

export const git = (root: string, ...args: string[]) =>
  execFileSync("git", [
    ...["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid"],
    ...["-c", "core.hooksPath=/dev/null", ...args],
  ]);
export const commit = (root: string) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", "state", "--allow-empty");
};
export const write = async (root: string, path: string, content: string) => {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
};
/** Records that the document at `toPath` came from `from`, and that it was edited there since. */
export async function recordMove(
  root: string,
  projectId: string,
  from: string,
  toPath: string,
): Promise<void> {
  const lineage = createDocumentMoveLineage({
    projectId,
    operationId: stableId("kdocop", { from }),
    fromPath: from,
    toPath,
    identityPath: from,
    sourceId: stableId("src", { projectId, path: from }),
    sourceContentHash: sha256("The bytes it had when it moved."),
    sourceUnitIds: ["unit_moved"],
  });
  await write(root, lineage.file, lineage.content);
}
/** Late enough for the stamps of what was just written to vouch for it. */
export const later = () => vi.setSystemTime(Date.now() + 60_000);

export async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-following-scan-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT }));
  for (const [path, content] of Object.entries(files)) await write(root, path, content);
  await write(root, ".gitignore", ".lervo/state/\n");
  git(root, "init", "-q");
  commit(root);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  return root;
}

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

/** Everything a scan says, in the order and with the keys it says it, but for texts and ranges. */
export const said = (scan: Scan) =>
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
export async function inspected(root: string) {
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

export const groupsOf = (...paths: string[]) => [...new Set(paths.map(snapshotGroupOf))].sort();

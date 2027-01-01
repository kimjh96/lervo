import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { KeptScanIndex } from "../src/kept-scan-index.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import { snapshotGroupOf } from "../src/snapshot-groups.js";

const projectId = "prj_keptscanindex";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-kept-scan-index-"));
  await applyInitPlan(await createInitPlan({ root, projectId }));
  for (const name of ["a", "b", "c", "d"]) await writeDocument(documentPath(name));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const documentPath = (name: string) => `docs/specifications/${name}.md`;

async function writeDocument(path: string) {
  const file = resolve(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `# ${path}\n\nText of ${path}.\n\n## More\n\nRest.\n`);
}

async function scanned() {
  return scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
  });
}
type Scan = Awaited<ReturnType<typeof scanned>>;

/** The scan's files that an edit replaces one for one, in the scan's order. */
const texts = ({ sources }: Scan) =>
  sources.filter(({ status, reason, path }) => {
    return status === "included" && reason === undefined && path.endsWith(".md");
  });

/** The changes of the sources at `paths` once `after` is the scan. */
const replacementsOf = (after: Scan, paths: readonly string[]) => ({
  placed: paths.map((path) => {
    const source = after.sources.find((candidate) => candidate.path === path)!;
    return { source, units: after.units.filter((unit) => unit.sourceId === source.sourceId) };
  }),
  gone: [],
});

function expectIndexOf(index: KeptScanIndex, scan: Scan) {
  const expected = KeptScanIndex.of(scan)!;
  expect(index.snapshotId).toBe(scan.snapshotId);
  expect(index.textBytes).toBe(expected.textBytes);
  expect(index.projection()).toEqual(expected.projection());
}

describe("a kept scan index with sources replaced", () => {
  // Each case names positions among the text sources.
  it.each([
    { which: "the first", at: (count: number) => [0].filter((at) => at < count) },
    { which: "the last", at: (count: number) => [count - 1] },
    { which: "two that adjoin", at: (count: number) => [count - 2, count - 1] },
    { which: "the first and the last, given last first", at: (count: number) => [count - 1, 0] },
    { which: "every one", at: (count: number) => Array.from({ length: count }, (_, at) => at) },
    { which: "none", at: () => [] },
  ])("is the index of the scan after the edit of $which", async ({ at }) => {
    const before = await scanned();
    const files = texts(before);
    const paths = at(files.length).map((position) => files[position]!.path);
    for (const [index, path] of paths.entries())
      await appendFile(
        resolve(root, path),
        `\n## Edit\n\n${"x".repeat(10 ** (3 + (index % 2)))}\n`,
      );
    const after = await scanned();
    expectIndexOf(KeptScanIndex.of(before)!.changed(replacementsOf(after, paths))!, after);
  });

  it("is the index of the scan after each of two edits of either document of one group", async () => {
    const first = documentPath("a");
    // Most groups of a small repository hold one source, whose position is 0 whatever the code says.
    let number = 0;
    while (snapshotGroupOf(documentPath(`a${number}`)) !== snapshotGroupOf(first)) number += 1;
    const second = documentPath(`a${number}`);
    await writeDocument(second);
    for (const path of [first, second]) {
      let index = KeptScanIndex.of(await scanned())!;
      for (const edit of ["One", "Two"]) {
        await appendFile(resolve(root, path), `\n## ${edit}\n\nText of edit ${edit}.\n`);
        const after = await scanned();
        index = index.changed(replacementsOf(after, [path]))!;
        expect(index.snapshotId).toBe(after.snapshotId);
      }
      expectIndexOf(index, await scanned());
    }
  });
});

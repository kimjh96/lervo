import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { KeptScanIndex } from "../src/kept-scan-index.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";

const projectId = "prj_keptscanindex";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-kept-scan-index-"));
  await applyInitPlan(await createInitPlan({ root, projectId }));
  for (const name of ["a", "b", "c", "d"]) {
    const file = resolve(root, `docs/specifications/${name}.md`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `# ${name}\n\nText of ${name}.\n\n## More\n\nRest.\n`);
  }
});
afterEach(() => rm(root, { recursive: true, force: true }));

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

/** The stored columns, whichever kind of byte array holds each. */
function columns(index: KeptScanIndex) {
  const { columns: held } = index.projection().header as { columns: Record<string, unknown> };
  return Object.fromEntries(
    Object.entries(held).map(([name, value]) => [
      name,
      ArrayBuffer.isView(value) ? Array.from(value as Uint8Array) : value,
    ]),
  );
}

describe("a kept scan index with sources replaced", () => {
  // Each case names positions among the text sources; a cell's length follows its byte count's
  // digits, which each edit adds to.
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
    const replacements = paths.map((path) => {
      const source = after.sources.find((candidate) => candidate.path === path)!;
      return { source, units: after.units.filter((unit) => unit.sourceId === source.sourceId) };
    });
    expect(columns(KeptScanIndex.of(before)!.replacing(replacements)!)).toEqual(
      columns(KeptScanIndex.of(after)!),
    );
  });
});

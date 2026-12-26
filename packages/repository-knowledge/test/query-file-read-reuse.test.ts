import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";

vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...actual, readRepositoryFile: vi.fn(actual.readRepositoryFile) };
});

const documents = ["README.md", "a.md", "b.md", "c.md"];
/** Long enough after a write that its stamp vouches for the bytes read. */
const SETTLED_MILLISECONDS = 60_000;

let root = "";
afterEach(async () => {
  vi.useRealTimers();
  if (root !== "") await rm(root, { recursive: true, force: true });
});

/** Prepares a query in the way each `lervo knowledge query` does, and names the files it read. */
async function filesReadByQuery(): Promise<string[]> {
  vi.mocked(readRepositoryFile).mockClear();
  await RepositoryKnowledgeQueryIndex.prepare({ repositoryRoot: root });
  return [
    ...new Set(vi.mocked(readRepositoryFile).mock.calls.map(([, entry]) => entry.path)),
  ].sort();
}

// A new document makes the query scan the whole repository; an edit alone may be patched into the
// corpus an earlier query kept, and would not show whether the scan loads the stored readings.
it("reads only the new and the edited file, from the readings an earlier query stored", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-query-file-reads-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryfilereads" }));
  for (const path of documents)
    await writeFile(resolve(root, path), `# ${path}\n\nThe text of ${path}.\n`);
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + SETTLED_MILLISECONDS);
  expect(await filesReadByQuery()).toEqual(expect.arrayContaining(documents));

  await writeFile(resolve(root, "b.md"), "# b.md\n\nThe edited text.\n");
  await writeFile(resolve(root, "d.md"), "# d.md\n\nThe text of d.md.\n");
  vi.setSystemTime(Date.now() + SETTLED_MILLISECONDS);
  expect(await filesReadByQuery()).toEqual(["b.md", "d.md"]);
});

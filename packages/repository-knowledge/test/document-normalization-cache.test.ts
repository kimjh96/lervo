import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { createDocumentNormalizationShardCache } from "../src/document-normalization-cache.js";
import type {
  DocumentNormalizationEnvelope,
  DocumentNormalizationResponse,
  RepositoryDocumentNormalizationCompiler,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const compiler = {
  descriptor: { compilerId: "lervo.fixture.cache" },
} as unknown as RepositoryDocumentNormalizationCompiler;
const envelope = {
  schemaVersion: 1,
  documents: [{ path: "docs/a.md", contentHash: "sha256:a" }],
} as unknown as DocumentNormalizationEnvelope;
const answer = (content: string) =>
  ({
    schemaVersion: 1,
    documents: [
      {
        sourcePath: "docs/a.md",
        outputs: [{ path: "docs/a.md", content, coveredUnitIndexes: [0] }],
      },
    ],
  }) as unknown as DocumentNormalizationResponse;

async function emptyCache() {
  const root = await mkdtemp(join(tmpdir(), "lervo-normalization-cache-"));
  roots.push(root);
  const files = async () =>
    (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  return {
    files,
    cache: createDocumentNormalizationShardCache({ repositoryRoot: root, compiler }),
  };
}

it("replaces an answer that a stopped write cut off, wherever it was cut", async () => {
  const { files, cache } = await emptyCache();
  await cache.store(envelope, answer("whole"));
  const [path] = await files();
  const whole = await readFile(path!);
  for (const length of [0, 1, Math.floor(whole.byteLength / 2), whole.byteLength - 2]) {
    await writeFile(path!, whole.subarray(0, length));
    expect(await cache.load(envelope)).toBeNull();
    await cache.store(envelope, answer("whole"));
    expect(await cache.load(envelope)).toEqual(answer("whole"));
  }
  expect(await files()).toEqual([path]);
});

it("replaces a whole answer, which a caller asks for again only after refusing it", async () => {
  const { cache } = await emptyCache();
  await cache.store(envelope, answer("refused"));
  await cache.store(envelope, answer("accepted"));
  expect(await cache.load(envelope)).toEqual(answer("accepted"));
});

it("lets several writers keep the same answer together", async () => {
  const { files, cache } = await emptyCache();
  await cache.store(envelope, answer("same"));
  const [path] = await files();
  for (let round = 0; round < 10; round++) {
    // With its folder in place the writers reach the file together.
    await rm(path!);
    await Promise.all(Array.from({ length: 4 }, () => cache.store(envelope, answer("same"))));
    expect(await cache.load(envelope)).toEqual(answer("same"));
    expect(await files()).toEqual([path]);
  }
});

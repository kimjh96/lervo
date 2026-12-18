import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";
import { stringify } from "yaml";

import { shardedKnowledgeArtifactPath } from "../src/artifact-paths.js";
import { execFileSync } from "node:child_process";

import { heldConceptRegistryItems } from "../src/concept-registry-holds.js";
import { KNOWLEDGE_CONCEPT_MAXIMUM_BYTES } from "../src/concept-registry-read.js";
import { loadStoredConcepts } from "../src/store-reader.js";
import { ConceptSidecarCache } from "../src/concept-sidecar-cache.js";
import {
  legacyStructuralConceptDirectory,
  structuralConceptDirectory,
} from "../src/structural-projection.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("retains every concept, registry order, invalid records, and reviewed duplicate precedence", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-"));
  roots.push(root);
  const ids = Array.from(
    { length: 37 },
    (_, index) => `concept_${index.toString(16).padStart(24, "0")}`,
  );
  const write = async (directory: string, id: string, title: string, assurance: string) => {
    const path = resolve(root, shardedKnowledgeArtifactPath(directory, id, "yaml"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      stringify({
        schemaVersion: 1,
        conceptId: id,
        title,
        path: `${id}.md`,
        ownership: "user",
        sourceUnitVersionIds: [],
        assurance,
      }),
    );
  };
  await Promise.all(
    ids.map((id, index) =>
      write(
        structuralConceptDirectory,
        id,
        `current:${index}`,
        index === 1 ? "human_reviewed" : "unreviewed",
      ),
    ),
  );
  await write(legacyStructuralConceptDirectory, ids[0]!, "reviewed legacy", "human_reviewed");
  await write(legacyStructuralConceptDirectory, ids[1]!, "unreviewed legacy", "unreviewed");
  const invalidFile = `${legacyStructuralConceptDirectory}/invalid.yaml`;
  await writeFile(resolve(root, invalidFile), "not: a concept\n");
  const values = await loadStoredConcepts(root);
  expect(
    values.filter((stored) => stored.value !== null).map((stored) => stored.value!.conceptId),
  ).toEqual(ids);
  expect(values[0]!.value!.title).toBe("reviewed legacy");
  expect(values[1]!.value!.title).toBe("current:1");
  expect(values.at(-1)).toMatchObject({ file: invalidFile, value: null });
  expect(values.at(-1)!.error).toContain("contract is invalid");
  const cold = new ConceptSidecarCache();
  expect(await loadStoredConcepts(root, cold)).toEqual(values);
  const warm = new ConceptSidecarCache(cold.snapshot());
  expect(await loadStoredConcepts(root, warm)).toEqual(values);
  expect(warm.statistics).toEqual({ reused: 39, decoded: 0 });
  expect(warm.snapshot()).toBeNull();
  const broken = JSON.parse(JSON.stringify(cold.snapshot()));
  broken.entries[0][1].sourceUnitVersionIds = "corrupt";
  const recovered = new ConceptSidecarCache(broken);
  expect(await loadStoredConcepts(root, recovered)).toEqual(values);
  expect(recovered.statistics).toEqual({ reused: 38, decoded: 1 });
  const incompatible = new ConceptSidecarCache({ ...broken, header: { build: "old-parser" } });
  expect(await loadStoredConcepts(root, incompatible)).toEqual(values);
  expect(incompatible.statistics).toEqual({ reused: 0, decoded: 39 });
  await write(structuralConceptDirectory, ids.at(-1)!, "changed", "unreviewed");
  const changed = new ConceptSidecarCache(cold.snapshot());
  expect(await loadStoredConcepts(root, changed)).toEqual(await loadStoredConcepts(root));
  expect(changed.statistics).toEqual({ reused: 38, decoded: 1 });
  await rm(
    resolve(root, shardedKnowledgeArtifactPath(legacyStructuralConceptDirectory, ids[0]!, "yaml")),
  );
  const deleted = new ConceptSidecarCache(changed.snapshot());
  expect(await loadStoredConcepts(root, deleted)).toEqual(await loadStoredConcepts(root));
  expect(deleted.statistics).toEqual({ reused: 38, decoded: 0 });
  expect(deleted.snapshot()).not.toBeNull();
  expect(
    (await loadStoredConcepts(root)).find((stored) => stored.value?.conceptId === ids.at(-1))?.value
      ?.title,
  ).toBe("changed");
});

// ADR-0713: a concept file past the bound or a link is held with its reason, never read through.
it("holds a concept past the bound and a linked concept file by name, and reads the rest", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-held-"));
  roots.push(root);
  const file = (id: string) => shardedKnowledgeArtifactPath(structuralConceptDirectory, id, "yaml");
  const readable = "concept_aa0000000000000000000000";
  const large = "concept_bb0000000000000000000000";
  const linked = "concept_cc0000000000000000000000";
  for (const id of [readable, large, linked])
    await mkdir(dirname(resolve(root, file(id))), { recursive: true });
  const concept = (id: string) =>
    stringify({
      schemaVersion: 1,
      conceptId: id,
      title: id,
      path: `${id}.md`,
      ownership: "user",
      sourceUnitVersionIds: [],
    });
  await writeFile(resolve(root, file(readable)), concept(readable));
  await writeFile(
    resolve(root, file(large)),
    `${concept(large)}padding: ${"x".repeat(KNOWLEDGE_CONCEPT_MAXIMUM_BYTES)}\n`,
  );
  await writeFile(resolve(root, "outside.yaml"), concept(linked));
  await symlink(resolve(root, "outside.yaml"), resolve(root, file(linked)));
  const stored = await loadStoredConcepts(root);
  expect(stored.find((item) => item.file === file(readable))?.value?.conceptId).toBe(readable);
  expect(stored.find((item) => item.file === file(large))).toMatchObject({
    value: null,
    heldReason: "over the 1 MiB concept bound",
  });
  expect(stored.find((item) => item.file === file(linked))).toMatchObject({
    value: null,
    heldReason: "a symbolic link",
  });
});

// A FIFO in the registry must be held, never opened in a way that waits for a writer.
it("holds a FIFO in the concept registry without waiting on it", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-fifo-"));
  roots.push(root);
  const file = shardedKnowledgeArtifactPath(
    structuralConceptDirectory,
    "concept_dd0000000000000000000000",
    "yaml",
  );
  await mkdir(dirname(resolve(root, file)), { recursive: true });
  execFileSync("mkfifo", [resolve(root, file)]);
  const timeout = new Promise<"timed out">((done) => setTimeout(() => done("timed out"), 2_000));
  const held = await Promise.race([
    loadStoredConcepts(root).then((stored) => heldConceptRegistryItems(root, stored)),
    timeout,
  ]);
  expect(held).toEqual([
    {
      file,
      conceptId: "concept_dd0000000000000000000000",
      documentPath: null,
      reason: "not a regular file",
    },
  ]);
});

// A held file's `path:` is untrusted: an absolute path or a control character is never used.
it("names no document from a held concept head that is absolute or carries control characters", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-head-"));
  roots.push(root);
  const write = async (id: string, path: string) => {
    const file = shardedKnowledgeArtifactPath(structuralConceptDirectory, id, "yaml");
    await mkdir(dirname(resolve(root, file)), { recursive: true });
    await writeFile(
      resolve(root, file),
      `conceptId: ${id}\npath: ${path}\npadding: ${"x".repeat(KNOWLEDGE_CONCEPT_MAXIMUM_BYTES)}\n`,
    );
    return file;
  };
  const absolute = await write("concept_ee0000000000000000000000", "/Users/someone/secret.md");
  const escaped = await write("concept_ef0000000000000000000000", "docs/\u001b[31mred.md");
  const relative = await write("concept_f00000000000000000000000", "docs/guide.md");
  const held = await heldConceptRegistryItems(root, await loadStoredConcepts(root));
  const documentOf = (file: string) => held.find((item) => item.file === file)?.documentPath;
  expect(documentOf(absolute)).toBeNull();
  expect(documentOf(escaped)).toBeNull();
  expect(documentOf(relative)).toBe("docs/guide.md");
});

it("keeps a sidecar whose plain fields the reader does not name, and reuses it", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-"));
  roots.push(root);
  const id = `concept_${"0".repeat(24)}`;
  const path = resolve(root, shardedKnowledgeArtifactPath(structuralConceptDirectory, id, "yaml"));
  await mkdir(dirname(path), { recursive: true });
  // The compiler writes bundleId, publicationProfile, and type, which StoredConcept does not name.
  await writeFile(
    path,
    stringify({
      schemaVersion: 1,
      conceptId: id,
      title: "With fields the reader does not name",
      path: `${id}.md`,
      ownership: "user",
      sourceUnitVersionIds: [],
      assurance: "unreviewed",
      bundleId: "bundle_000000000000000000000000",
      publicationProfile: "explanation",
      type: "decision",
      extension: { note: "plain data", shared: [1, 2] },
    }),
  );
  const cold = new ConceptSidecarCache();
  const values = await loadStoredConcepts(root, cold);
  expect(cold.statistics).toEqual({ reused: 0, decoded: 1 });
  const warm = new ConceptSidecarCache(cold.snapshot());
  expect(await loadStoredConcepts(root, warm)).toEqual(values);
  expect(warm.statistics).toEqual({ reused: 1, decoded: 0 });
  expect(warm.snapshot()).toBeNull();
});

it("stores nothing again when only sidecars it cannot keep were decoded", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-"));
  roots.push(root);
  const head = (id: string, title: string) =>
    stringify({
      schemaVersion: 1,
      conceptId: id,
      title,
      path: `${id}.md`,
      ownership: "user",
      sourceUnitVersionIds: [],
      assurance: "unreviewed",
    });
  // A cycle (an alias to its own parent), a YAML 1.1 timestamp, which decodes to a Date, and
  // numbers that are not finite.
  const sidecars = [
    ["0", `${head(`concept_${"0".repeat(24)}`, "With a cycle")}extension: &self\n  self: *self\n`],
    [
      "1",
      `%YAML 1.1\n---\n${head(`concept_${"1".repeat(24)}`, "With a timestamp")}reviewed: 2001-12-14\n`,
    ],
    ["2", `${head(`concept_${"2".repeat(24)}`, "With infinity")}limits: [.inf, .nan]\n`],
  ] as const;
  for (const [digit, text] of sidecars) {
    const id = `concept_${digit.repeat(24)}`;
    const path = resolve(
      root,
      shardedKnowledgeArtifactPath(structuralConceptDirectory, id, "yaml"),
    );
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  const cold = new ConceptSidecarCache();
  const values = await loadStoredConcepts(root, cold);
  expect(values.map((stored) => stored.value?.conceptId)).toEqual([
    `concept_${"0".repeat(24)}`,
    `concept_${"1".repeat(24)}`,
    `concept_${"2".repeat(24)}`,
  ]);
  const stored = cold.snapshot();
  expect(stored?.entries).toEqual([]);
  const warm = new ConceptSidecarCache(stored);
  expect(await loadStoredConcepts(root, warm)).toEqual(values);
  expect(warm.statistics).toEqual({ reused: 0, decoded: 3 });
  expect(warm.snapshot()).toBeNull();
});

it("keeps a sidecar that names one value twice, and stores what was decoded, not what changed", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-concepts-"));
  roots.push(root);
  const id = `concept_${"0".repeat(24)}`;
  const path = resolve(root, shardedKnowledgeArtifactPath(structuralConceptDirectory, id, "yaml"));
  await mkdir(dirname(path), { recursive: true });
  // An alias to a sibling repeats a value without a cycle, so the value is plain data.
  await writeFile(
    path,
    `${stringify({
      schemaVersion: 1,
      conceptId: id,
      title: "With a repeated value",
      path: `${id}.md`,
      ownership: "user",
      sourceUnitVersionIds: [],
      assurance: "unreviewed",
    })}extension:\n  first: &shared {k: 1}\n  second: *shared\n`,
  );
  const cold = new ConceptSidecarCache();
  const [decoded] = await loadStoredConcepts(root, cold);
  const expected = structuredClone(decoded);
  // A caller that changes what it was given does not change what the cache stores.
  (decoded!.value as unknown as { title: string }).title = "Changed by the caller";
  const warm = new ConceptSidecarCache(cold.snapshot());
  expect(await loadStoredConcepts(root, warm)).toEqual([expected]);
  expect(warm.statistics).toEqual({ reused: 1, decoded: 0 });
});

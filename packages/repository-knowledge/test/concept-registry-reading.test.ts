import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { conceptRegistryDigest } from "../src/concept-registry-holds.js";
import { readConceptRegistryFile } from "../src/concept-registry-read.js";
import { KeptConceptFiles, readConceptRegistry } from "../src/concept-registry-reading.js";
import { loadStoredConcepts } from "../src/store-reader.js";
import type { KeyedPreparationProjection } from "../src/types.js";

vi.mock("../src/concept-registry-read.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/concept-registry-read.js")>();
  return { ...original, readConceptRegistryFile: vi.fn(original.readConceptRegistryFile) };
});
const readFileOf = vi.mocked(readConceptRegistryFile);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const conceptPath = (digit: string): string =>
  `.lervo/state/knowledge/current/structural/concepts/${digit.repeat(2)}/concept_${digit.repeat(24)}.yaml`;

async function writeConcept(root: string, digit: string, title: string): Promise<void> {
  const path = resolve(root, conceptPath(digit));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    [
      "schemaVersion: 1",
      `conceptId: ${basename(path, ".yaml")}`,
      `title: ${title}`,
      `path: docs/${digit}.md`,
      "ownership: user",
      "sourceUnitVersionIds:",
      `  - unitv_${digit}`,
      "",
    ].join("\n"),
  );
}

async function registry(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-registry-"));
  roots.push(root);
  for (const digit of ["a", "b", "c"]) await writeConcept(root, digit, `Title ${digit}`);
  return root;
}

/** A clock far enough past the files' last change for a stamp to prove a reading. */
const later = (): number => Date.now() + 60_000;

/** One reading, which must be what a reading of every file gives, and the names it opened. */
async function reading(
  root: string,
  stored: KeyedPreparationProjection | null,
  now: () => number = later,
) {
  const whole = await loadStoredConcepts(root);
  const digest = await conceptRegistryDigest(root, whole);
  const kept = new KeptConceptFiles(stored, root, now);
  readFileOf.mockClear();
  const { concepts, contentHashes } = await readConceptRegistry(root, kept);
  const opened = readFileOf.mock.calls.map(([path]) => basename(path, ".yaml").at(-1)).sort();
  expect(concepts).toEqual(whole);
  // Every concept that was read, kept or not, comes with the hash of its bytes.
  expect([...contentHashes.keys()].sort()).toEqual(
    whole.flatMap(({ file, value }) => (value === null ? [] : [file])).sort(),
  );
  expect(await conceptRegistryDigest(root, concepts, contentHashes)).toEqual(digest);
  return { opened, snapshot: kept.snapshot() };
}

it("opens only the files that were written since the last reading", async () => {
  const root = await registry();
  const first = await reading(root, null);
  expect(first.opened).toEqual(["a", "b", "c"]);
  expect(await reading(root, first.snapshot)).toEqual({ opened: [], snapshot: null });

  await writeConcept(root, "b", "Title B");
  const second = await reading(root, first.snapshot);
  expect(second.opened).toEqual(["b"]);
  expect(await reading(root, second.snapshot)).toEqual({ opened: [], snapshot: null });

  // The same size and modification time, as a restored file has.
  const path = resolve(root, conceptPath("c"));
  const at = new Date(Date.now() - 3_600_000);
  await utimes(path, at, at);
  const third = await reading(root, second.snapshot);
  expect(third.opened).toEqual(["c"]);
  await writeConcept(root, "c", "Title z");
  await utimes(path, at, at);
  expect((await reading(root, third.snapshot)).opened).toEqual(["c"]);
});

it("forgets a file that is gone and holds one that cannot be read", async () => {
  const root = await registry();
  const { snapshot } = await reading(root, null);
  await rm(resolve(root, conceptPath("a")));
  const fewer = await reading(root, snapshot);
  expect(fewer.opened).toEqual([]);
  expect(fewer.snapshot?.entries).toHaveLength(2);

  await writeFile(resolve(root, conceptPath("b")), "title: [\n");
  await rm(resolve(root, conceptPath("c")));
  await symlink(resolve(root, conceptPath("b")), resolve(root, conceptPath("c")));
  const held = await reading(root, fewer.snapshot);
  expect(held.snapshot).toEqual({ header: { schemaVersion: 1 }, entries: [] });
});

it("keeps no reading that a stamp cannot vouch for", async () => {
  const root = await registry();
  // Changed too lately: another write within the same tick would leave the stamp as it is.
  const { snapshot } = await reading(root, null, Date.now);
  expect(snapshot).toBeNull();

  // Written between the look at the file and the reading of it.
  const kept = new KeptConceptFiles(null, root, later);
  const file = conceptPath("a");
  kept.known(file);
  const bytes = await readFile(resolve(root, file));
  await writeConcept(root, "a", "Title A, later");
  const [concept] = await loadStoredConcepts(root);
  kept.read(file, concept!.value!, bytes);
  expect(kept.snapshot()?.entries ?? []).toEqual([]);
});

it("takes nothing from another version's reading, nor a value that is no concept", async () => {
  const root = await registry();
  const { snapshot } = await reading(root, null);
  const { entries } = snapshot!;
  expect((await reading(root, { header: { schemaVersion: 0 }, entries })).opened).toHaveLength(3);
  const broken = entries.map(([key, value]): [string, unknown] => [
    key,
    { ...(value as object), concept: { title: "no concept" } },
  ]);
  const again = await reading(root, { header: { schemaVersion: 1 }, entries: broken });
  expect(again.opened).toEqual(["a", "b", "c"]);
  // Files are read side by side, so the order they are kept in says nothing.
  expect(new Map(again.snapshot!.entries)).toEqual(new Map(entries));
});

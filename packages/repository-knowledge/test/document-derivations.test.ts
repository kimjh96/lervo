import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  documentReferenceReader,
  type DocumentDerivationKind,
  type DocumentDerivations,
} from "../src/document-derivations.js";
import {
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  documentDerivations,
  inspectRepositoryKnowledgeCurrency,
  scanCompleteConfiguredRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Derivations that also tell which kinds were computed since the last look. */
function counted(): { derivations: DocumentDerivations; computed: () => Record<string, number> } {
  const held = documentDerivations();
  let counts: Record<string, number> = {};
  return {
    derivations: {
      derive: <T>(kind: DocumentDerivationKind, key: string, compute: () => T): T =>
        held.derive(kind, key, () => {
          counts[kind] = (counts[kind] ?? 0) + 1;
          return compute();
        }),
      settle: () => held.settle(),
    },
    computed: () => {
      const seen = counts;
      counts = {};
      return seen;
    },
  };
}

describe("document derivations", () => {
  it("keeps a value for the next inspection and drops what an inspection did not ask for", () => {
    const { derivations, computed } = counted();
    const ask = (key: string) => derivations.derive("references", key, () => [key]);
    const first = ask("a");
    ask("b");
    expect(ask("a")).toBe(first);
    expect(computed()).toEqual({ references: 2 });
    derivations.settle();
    expect(ask("a")).toBe(first);
    expect(computed()).toEqual({});
    derivations.settle();
    // "b" was not asked for between the two ends, so it is gone and "a" is not.
    ask("a");
    ask("b");
    expect(computed()).toEqual({ references: 1 });
  });

  it("keeps an undefined value and one kind's key apart from another's", () => {
    const { derivations, computed } = counted();
    derivations.derive("references", "k", () => undefined);
    derivations.derive("references", "k", () => undefined);
    derivations.derive("concept_file", "k", () => undefined);
    expect(computed()).toEqual({ references: 1, concept_file: 1 });
  });

  it("reads references again when the text or the path differs, and only then", () => {
    const { derivations, computed } = counted();
    const read = documentReferenceReader(derivations);
    const plain = documentReferenceReader(undefined);
    const text = "# A\n\nSee [b](b.md).\n";
    const documents = [
      { path: "docs/a.md", content: text },
      { path: "docs/deep/a.md", content: text },
      { path: "docs/a.md", content: text.replace("b.md", "c.md") },
    ];
    for (const document of documents) expect(read(document)).toEqual(plain(document));
    expect(computed()).toEqual({ references: 3 });
    for (const document of documents) expect(read(document)).toEqual(plain(document));
    expect(computed()).toEqual({});
  });
});

const DOCUMENTS = 12;

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-derivations-"));
  roots.push(root);
  await mkdir(resolve(root, "docs/guides"), { recursive: true });
  await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nCanonical policy.\n");
  for (let index = 1; index <= DOCUMENTS; index += 1)
    await writeFile(
      resolve(root, `docs/guides/guide-${index}.md`),
      `# Guide ${index}\n\nSee [the next](guide-${(index % DOCUMENTS) + 1}.md).\n`,
    );
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_derivations" }));
  return root;
}

/** Every plan one discovery makes of the repository as it is now. */
async function plans(root: string, derivations?: DocumentDerivations) {
  const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const shared = {
    repositoryRoot: root,
    preparedScan: scan,
    documentFacts: undefined,
    derivations,
  };
  return {
    layout: await createRepositoryLayoutMigrationPlan(shared),
    migration: await createKnowledgeMigrationPlan({ ...shared, mode: "migrate" }),
    bridge: await createKnowledgeInstructionBridgePlan({ ...shared, provider: "claude" }),
    currency: await inspectRepositoryKnowledgeCurrency(root, {
      preparedScan: scan,
      ...(derivations === undefined ? {} : { derivations }),
    }),
  };
}

it("plans the same after every kind of edit, deriving only the documents it reaches", async () => {
  const root = await repository();
  const guide = (name: string) => resolve(root, "docs/guides", `${name}.md`);
  const { derivations, computed } = counted();
  const inspect = async () => {
    const reused = await plans(root, derivations);
    derivations.settle();
    const derived = computed();
    expect(reused).toEqual(await plans(root));
    return derived;
  };

  const first = await inspect();
  expect(first.concept_file).toBeGreaterThan(DOCUMENTS);
  expect(first.references).toBeGreaterThanOrEqual(DOCUMENTS);
  expect(await inspect()).toEqual({});

  await writeFile(guide("guide-3"), "# Guide three\n\nSee [the first](guide-1.md).\n");
  // The document's own concept and the one of its category, which names every member's version.
  expect(await inspect()).toEqual({ concept_file: 2, references: 1 });

  await writeFile(guide("added"), "# Added\n\nSee [the first](guide-1.md).\n");
  expect((await inspect()).references).toBe(1);

  await rename(guide("guide-5"), guide("renamed"));
  expect((await inspect()).references).toBe(1);

  await rm(guide("guide-7"));
  expect((await inspect()).references ?? 0).toBe(0);
}, 60_000);

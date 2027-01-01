import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { sha256, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import {
  documentProposalItemId,
  encodeDocumentProposal,
} from "../src/knowledge-store-document-proposal.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import {
  inspectDocumentProposals,
  recordDocumentProposalOffered,
} from "../src/knowledge-proposal-lifecycle.js";
import {
  MAXIMUM_UNSHOWN_NORMALIZATION_PROPOSALS,
  normalizationBacklogFull,
  readNormalizationBacklog,
  withNormalizationBacklog,
} from "../src/normalization-backlog.js";
import {
  isolateKnowledgeStoreState,
  storeRepository,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import { moved, sync } from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const SOURCE = "# Page\n\nOld line.\n";

/** Commits `count` pages and stores a proposal of `kind` for each; `text` makes its content new. */
async function propose(
  root: string,
  kind: string,
  count: number,
  text = "New line.",
): Promise<void> {
  const paths = Array.from({ length: count }, (_, index) => `docs/${kind}-${index}.md`);
  for (const path of paths) await write(root, path, SOURCE);
  git(root, "add", "docs");
  git(root, "commit", "--quiet", "--allow-empty", "-m", `docs: add ${kind} pages`);
  // A proposal waits on what origin holds.
  git(root, "push", "--quiet", "origin", "main");
  await withStore(root, async (store) => {
    const content = new TextEncoder().encode(`# Page\n\n${text}\n`);
    await store.artifacts.put(content);
    await store.artifacts.put(new TextEncoder().encode(SOURCE));
    const items = paths.map((path) => ({
      itemId: documentProposalItemId(path, sha256(SOURCE)),
      encoded: encodeDocumentProposal({
        schemaVersion: 1,
        path,
        baseHash: sha256(SOURCE),
        contentHash: sha256(content),
        checkoutDigest: sha256("another checkout"),
        kinds: [kind as "normalization"],
      }),
    }));
    await writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(kind + text).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(store).version,
        afterRequestIds: [],
        changes: items.map(({ itemId, encoded }) => ({
          itemId,
          kind: "document_proposal" as const,
          contentHash: sha256(encoded),
        })),
      },
      contents: new Map(items.map(({ encoded }) => [sha256(encoded), encoded])),
      writer: "local",
    });
  });
}

/** Shows a session the proposal for `path`. */
const show = (root: string, path: string) =>
  withStore(root, async (store) => {
    const { proposals } = await inspectDocumentProposals(store, root);
    const proposal = proposals.find((candidate) => candidate.path === path)!;
    recordDocumentProposalOffered(store, proposal, sha256("a session"), new Date());
  });

it("counts the normalization proposals no session was shown, and only those", async () => {
  const root = await moved();
  const limit = MAXIMUM_UNSHOWN_NORMALIZATION_PROPOSALS;
  await propose(root, "canonicalization", 3);
  expect(await readNormalizationBacklog(root)).toEqual({ unshownProposals: 0, limit });
  await propose(root, "normalization", limit);
  const full = await readNormalizationBacklog(root);
  expect(full).toEqual({ unshownProposals: limit, limit });
  expect(normalizationBacklogFull(full)).toBe(true);
  // The upkeep asks from its view, where no store of its own lies.
  expect(await readNormalizationBacklog((await sync(root)).viewRoot)).toEqual(full);

  await show(root, "docs/normalization-0.md");
  const open = await readNormalizationBacklog(root);
  expect(open).toEqual({ unshownProposals: limit - 1, limit });
  expect(normalizationBacklogFull(open)).toBe(false);

  // New content for a shown one was shown to nobody.
  await propose(root, "normalization", 1, "Newer line.");
  expect(await readNormalizationBacklog(root)).toEqual({ unshownProposals: limit, limit });
}, 60_000);

it("paces nothing where the repository keeps its own knowledge", async () => {
  const root = await storeRepository({ "docs/guide.md": SOURCE });
  expect(await readNormalizationBacklog(root)).toBeNull();
  expect(normalizationBacklogFull(null)).toBe(false);
});

it("fails on a store it cannot read instead of taking it for none", async () => {
  const root = await moved();
  const store = await knowledgeStoreDirectoryOf(root);
  const database = (await readdir(store)).find((name) => name.endsWith(".sqlite"))!;
  await writeFile(join(store, database), "no database");
  await expect(readNormalizationBacklog(root)).rejects.toThrow();
});

it.each([
  { counted: "nothing was ever counted", last: undefined, expected: undefined },
  { counted: "nothing waited", last: 0, expected: undefined },
  {
    counted: "documents waited",
    last: 1_520,
    expected: { state: "open", waitingDocuments: 1_520, unshownProposals: 0, limit: 20 },
  },
])(
  "says what normalization waits for by the last count when $counted and the debt now is unknown (ADR-1213)",
  async ({ last, expected }) => {
    const debt = { canonicalization: 0, lifecycle: 0, historical: 0 };
    const status: KnowledgeConvergenceStatus = {
      transport: "ready",
      state: "queued",
      outstanding: 1,
      oldestAgeMilliseconds: 5,
      activeStage: "assessment",
      reason: null,
      lastVerifiedCurrency: null,
      debtCounts: null,
      ...(last === undefined
        ? {}
        : {
            lastCountedDebt: {
              countedAt: "2027-01-01T07:33:00.000Z",
              debtCounts: { ...debt, normalization: last },
            },
          }),
    };
    const storage = { paths: { repositoryRoot: "/fixture" } } as Parameters<
      typeof withNormalizationBacklog
    >[0];
    const read = async () => ({ unshownProposals: 0, limit: 20 });
    expect((await withNormalizationBacklog(storage, status, read)).normalizationBacklog).toEqual(
      expected,
    );
  },
);

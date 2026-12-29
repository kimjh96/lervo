// The parts of a split whose source a commit changed (ADR-1103).
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  documentProposalItemId,
  encodeDocumentProposal,
} from "../src/knowledge-store-document-proposal.js";
import { knowledgeStoreViewBase } from "../src/knowledge-store-view-base.js";
import { withdrawUndoneSplitParts } from "../src/knowledge-store-view-split-parts.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import { isolateKnowledgeStoreState, withStore } from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import {
  commitGuide,
  exists,
  GUIDE,
  guideIn,
  harvestOnly,
  moved,
  proposals,
  RECORD,
  sync,
} from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const INDEX = "# Guide\n\n- [First](guide/first.md)\n- [Second](guide/second.md)\n";
const PARTS = {
  "docs/guide/first.md": "# First\n\nOld first line.\n",
  "docs/guide/second.md": "# Second\n\nOld second line.\n",
};
const OWN = "# Guide\n\nThe owner's new text.\n";

const splitRecord = (source: string, outputs: Record<string, string>) =>
  `schemaVersion: 1\nsourcePath: docs/guide.md\nsourceContentHash: ${sha256(source)}\noutputs:\n${Object.entries(
    outputs,
  )
    .map(([path, text]) => `  - contentHash: ${sha256(text)}\n    path: ${path}\n`)
    .join("")}`;

/** Splits the guide in the view and harvests it, as a normalization there does. */
async function split(root: string) {
  const location = await sync(root);
  const source = await guideIn(location);
  await writeFile(join(location.viewRoot, "docs/guide.md"), INDEX);
  for (const [path, text] of Object.entries(PARTS)) await write(location.viewRoot, path, text);
  await writeFile(
    join(location.viewRoot, RECORD),
    splitRecord(source, { "docs/guide.md": INDEX, ...PARTS }),
  );
  return harvestOnly(root, location);
}

const partsIn = async (viewRoot: string) =>
  (
    await Promise.all(
      Object.keys(PARTS).map(async (path) => ((await exists(join(viewRoot, path))) ? [path] : [])),
    )
  ).flat();
const proposedPaths = async (root: string) =>
  (await proposals(root)).map((proposal) => proposal.path).sort();
const storeVersion = (root: string) =>
  withStore(root, async (store) => readKnowledgeStore(store).version);

/** Rewrites a stored proposal as another checkout's, with the same bytes. */
async function giveToAnotherCheckout(root: string, path: string): Promise<void> {
  const stored = (await proposals(root)).find((candidate) => candidate.path === path)!;
  const encoded = encodeDocumentProposal({
    schemaVersion: 1,
    path,
    baseHash: stored.baseHash,
    contentHash: stored.contentHash,
    checkoutDigest: sha256("elsewhere"),
    kinds: stored.kinds,
  });
  await withStore(root, (store) =>
    writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(`${path} elsewhere`).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(store).version,
        afterRequestIds: [],
        changes: [
          { itemId: stored.itemId, kind: "document_proposal", contentHash: sha256(encoded) },
        ],
      },
      contents: new Map([[sha256(encoded), encoded]]),
      writer: "local",
    }),
  );
}

describe("the parts of a split in the knowledge store view", () => {
  it("stay while the source waits for the split, and once a commit applied it", async () => {
    const root = await moved();
    expect(await split(root)).toMatchObject({ status: "stored", proposals: 3 });
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    await commitGuide(root, INDEX);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    await commitGuide(root, "# Guide\n\nEdited by hand, see [Second](guide/second.md).\n");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    expect(await proposedPaths(root)).toEqual(expect.arrayContaining(Object.keys(PARTS)));
  });

  it("leave the view and the store once a commit writes the source whole again", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, OWN);
    const location = await sync(root);
    expect(await guideIn(location)).toBe(OWN);
    expect(await partsIn(location.viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md"]);
    // Nothing is left to withdraw, so the next sync neither writes nor moves.
    const version = await storeVersion(root);
    const head = git(location.viewRoot, "rev-parse", "HEAD");
    await sync(root);
    expect(await storeVersion(root)).toBe(version);
    expect(git(location.viewRoot, "rev-parse", "HEAD")).toBe(head);
  });

  it("leave when a commit removed the source", async () => {
    const root = await moved();
    await split(root);
    git(root, "rm", "--quiet", "docs/guide.md");
    git(root, "commit", "--quiet", "-m", "docs: remove the guide");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
  });

  it("let a new split take their paths in the turn that withdraws them", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, OWN);
    expect(await split(root)).toMatchObject({ status: "stored", proposals: 3, raced: 0 });
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("are withdrawn again when a second split wrote the same parts", async () => {
    const root = await moved();
    for (const text of [OWN, `${OWN}\nAnd more.\n`]) {
      await split(root);
      expect(await proposedPaths(root)).toEqual(expect.arrayContaining(Object.keys(PARTS)));
      await commitGuide(root, text);
      await sync(root);
      expect(await proposedPaths(root)).toEqual(["docs/guide.md"]);
    }
  });

  it("stay stored but out of this view when another checkout proposed them", async () => {
    const root = await moved();
    await split(root);
    await giveToAnotherCheckout(root, "docs/guide/first.md");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", "docs/guide/first.md"]);
    // The view read that proposal, so a new split here replaces it instead of racing it forever.
    expect(await split(root)).toMatchObject({ status: "stored", proposals: 3, raced: 0 });
  });

  it("keep a proposal for a part that a commit already holds", async () => {
    const root = await moved();
    await split(root);
    const [first] = Object.keys(PARTS) as [keyof typeof PARTS];
    await write(root, first, PARTS[first]);
    git(root, "add", first);
    git(root, "commit", "--quiet", "-m", "docs: take one part");
    const location = await sync(root);
    await writeFile(join(location.viewRoot, first), "# First\n\nCorrected line.\n");
    await harvestOnly(root, location);
    await commitGuide(root, OWN);
    const { viewRoot } = await sync(root);
    expect(await readFile(join(viewRoot, first), "utf8")).toContain("Corrected line.");
    expect(await proposals(root)).toContainEqual(
      expect.objectContaining({ path: first, baseHash: sha256(PARTS[first]) }),
    );
  });

  it("leave a new document that no split wrote", async () => {
    const root = await moved();
    const location = await sync(root);
    await write(location.viewRoot, "docs/new.md", "# New\n");
    await harvestOnly(root, location);
    await commitGuide(root, OWN);
    expect(await exists(join((await sync(root)).viewRoot, "docs/new.md"))).toBe(true);
    expect((await proposals(root)).map((proposal) => proposal.itemId)).toContain(
      documentProposalItemId("docs/new.md", null),
    );
  });

  it("stay stored when another writer changed one after it was read, until the next sync", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, OWN);
    const head = git(root, "rev-parse", "HEAD").trim();
    const { undoneParts } = await withStore(root, (store) =>
      knowledgeStoreViewBase(root, store, head),
    );
    expect(undoneParts.map((part) => part.path).sort()).toEqual(Object.keys(PARTS));
    await giveToAnotherCheckout(root, "docs/guide/first.md");
    expect(
      await withStore(root, (store) => withdrawUndoneSplitParts(store, root, undoneParts)),
    ).toBe(false);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    await sync(root);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", "docs/guide/first.md"]);
  });
});

describe("the date of the view's base", () => {
  it("is the date of the commit it is built on", async () => {
    const root = await moved();
    await commitGuide(root, `${GUIDE}\nMore.\n`);
    const { viewRoot } = await sync(root);
    const committed = git(root, "show", "--no-patch", "--format=%cI", "HEAD");
    expect(git(viewRoot, "show", "--no-patch", "--format=%cI", "HEAD^")).toBe(committed);
    expect(git(viewRoot, "show", "--no-patch", "--format=%cI", "HEAD")).toBe(committed);
    expect(git(viewRoot, "show", "--no-patch", "--format=%aI", "HEAD")).toBe(committed);
  });
});

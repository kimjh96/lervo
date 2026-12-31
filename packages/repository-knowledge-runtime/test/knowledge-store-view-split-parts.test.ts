// The parts of a split whose source a commit changed (ADR-1103).
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import {
  documentProposalItemId,
  encodeDocumentProposal,
  type DocumentProposal,
} from "../src/knowledge-store-document-proposal.js";
import { inspectDocumentProposals } from "../src/knowledge-proposal-lifecycle.js";
import { knowledgeStoreViewBase } from "../src/knowledge-store-view-base.js";
import { withdrawUndoneSplits } from "../src/knowledge-store-view-split-parts.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import {
  activateEventWriter,
  isolateKnowledgeStoreState,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import {
  commitGuide,
  exists,
  GUIDE,
  guideIn,
  harvestOnly,
  INTEGRATION_REF,
  moved,
  proposalEnds,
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
async function split(root: string, index: string | null = INDEX) {
  const location = await sync(root);
  const source = await guideIn(location);
  if (index === null) await rm(join(location.viewRoot, "docs/guide.md"));
  else await writeFile(join(location.viewRoot, "docs/guide.md"), index);
  for (const [path, text] of Object.entries(PARTS)) await write(location.viewRoot, path, text);
  await writeFile(
    join(location.viewRoot, RECORD),
    splitRecord(source, { ...(index === null ? {} : { "docs/guide.md": index }), ...PARTS }),
  );
  return harvestOnly(root, location);
}

/** What a commit that touches a document would be offered: the proposals pending on `origin`. */
const offered = (root: string) =>
  withStore(root, async (store) =>
    (await inspectDocumentProposals(store, root)).proposals
      .filter((proposal) => proposal.pending)
      .map((proposal) => proposal.path)
      .sort(),
  );
const push = (root: string) => git(root, "push", "--quiet", "--force", "origin", "HEAD:main");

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

/** Stores `stored` as they are given, under a request of their own. */
async function storeProposals(root: string, key: string, stored: DocumentProposal[]) {
  const encoded = stored.map((proposal) => encodeDocumentProposal(proposal));
  await withStore(root, (store) =>
    writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(key).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(store).version,
        afterRequestIds: [],
        changes: stored.map((proposal, index) => ({
          itemId: documentProposalItemId(proposal.path, proposal.baseHash),
          kind: "document_proposal",
          contentHash: sha256(encoded[index]!),
        })),
      },
      contents: new Map(encoded.map((text) => [sha256(text), text])),
      writer: "local",
    }),
  );
}
/** The proposal as it was stored, without what the fixture read beside it. */
const proposalOf = ({
  itemId: _itemId,
  itemContentHash: _hash,
  text: _text,
  ...proposal
}: Awaited<ReturnType<typeof proposals>>[number]): DocumentProposal => proposal;

/** Rewrites a stored proposal as another checkout's, with the same bytes. */
async function giveToAnotherCheckout(root: string, path: string): Promise<void> {
  const stored = (await proposals(root)).find((candidate) => candidate.path === path)!;
  await storeProposals(root, `${path} elsewhere`, [
    { ...proposalOf(stored), checkoutDigest: sha256("elsewhere") },
  ]);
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
    expect(await proposedPaths(root)).toEqual([]);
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

  it.each([
    [35, 3],
    // An older reader refuses the state, so below it such an end is unknown.
    [34, 0],
  ] as const)("leave their reason in the store at event schema %i", async (writer, ends) => {
    const root = await moved();
    await activateEventWriter(root, writer);
    await split(root);
    await commitGuide(root, OWN);
    await sync(root);
    expect(await proposedPaths(root)).toEqual([]);
    const said = await proposalEnds(root);
    expect(said).toHaveLength(ends);
    for (const end of said) expect(end).toMatchObject({ reasonCode: "split_undone" });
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
      expect(await proposedPaths(root)).toEqual([]);
    }
  });

  it("stay stored but out of this view when another checkout proposed them", async () => {
    const root = await moved();
    await split(root);
    await giveToAnotherCheckout(root, "docs/guide/first.md");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual(["docs/guide/first.md"]);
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

  // Nari's review of 1dcbafe4fc: the parts went and the index stayed, so a commit that reached
  // origin late, or was taken back, offered an index whose parts were nowhere.
  it("never leave the source's index offered without them, before the rewrite is pushed", async () => {
    const root = await moved();
    push(root);
    await split(root);
    expect(await offered(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    await commitGuide(root, OWN);
    expect(await offered(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    await sync(root);
    expect(await offered(root)).toEqual([]);
  });

  it.each([
    ["reverted", (root: string) => git(root, "revert", "--no-edit", "HEAD")],
    ["taken back", (root: string) => git(root, "reset", "--hard", "--quiet", "HEAD^")],
  ])(
    "go with the source's index, so a rewrite that is %s leaves the text whole",
    async (_, back) => {
      const root = await moved();
      await split(root);
      await commitGuide(root, OWN);
      await sync(root);
      back(root);
      push(root);
      const location = await sync(root);
      expect(await guideIn(location)).toBe(GUIDE);
      expect(await partsIn(location.viewRoot)).toEqual([]);
      expect(await offered(root)).toEqual([]);
      // The source waits for normalization again, and its next split is whole.
      await split(root);
      expect(await offered(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    },
  );

  it("stay once a commit took the index, whatever the source says later", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, INDEX);
    for (const text of ["# Guide\n\nNo part is named.\n", OWN]) {
      await commitGuide(root, text);
      expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    }
    git(root, "mv", "docs/guide.md", "docs/handbook.md");
    git(root, "commit", "--quiet", "-m", "docs: rename the guide");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    expect(await proposedPaths(root)).toEqual(expect.arrayContaining(Object.keys(PARTS)));
  });

  // Nari's review of 4de5006730: main edited the source while a pull request held the index, so the
  // merge brought an index whose parts were nowhere.
  it.each([
    ["a local branch", (root: string) => git(root, "branch", "taken")],
    [
      "a branch of origin",
      (root: string) => git(root, "push", "--quiet", "origin", "HEAD:refs/heads/taken"),
    ],
  ])("stay while %s holds the index and main does not", async (_, keep) => {
    const root = await moved();
    await split(root);
    git(root, "checkout", "--quiet", "--detach");
    await commitGuide(root, INDEX);
    keep(root);
    const taken = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "--quiet", "main");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    git(root, "merge", "--quiet", "--no-edit", "--strategy-option=theirs", taken);
    const location = await sync(root);
    expect(await guideIn(location)).toBe(INDEX);
    expect(await partsIn(location.viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("leave once such a branch is gone without its merge", async () => {
    const root = await moved();
    await split(root);
    git(root, "checkout", "--quiet", "-b", "taken");
    await commitGuide(root, INDEX);
    git(root, "checkout", "--quiet", "main");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    git(root, "branch", "--quiet", "-D", "taken");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual([]);
  });

  it("leave though the view's own branch holds the index", async () => {
    const root = await moved();
    await split(root);
    // The branch follows the view's base when that moves.
    await write(root, "docs/other.md", "# Other\n");
    git(root, "add", "docs/other.md");
    git(root, "commit", "--quiet", "-m", "docs: add another");
    await sync(root);
    expect(git(root, "show", `${INTEGRATION_REF}:docs/guide.md`)).toContain("(guide/first.md)");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
  });

  it("stay while the delegation that names the view's branch cannot be read", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, OWN);
    const path = join(root, CONVERGENCE_DELEGATION_PATH);
    const delegation = await readFile(path);
    await writeFile(path, "{");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    await writeFile(path, delegation);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
  });

  it("leave when only a version from before the split named them", async () => {
    const root = await moved();
    const whole = await readFile(join(root, "docs/guide.md"), "utf8");
    await commitGuide(root, INDEX);
    await commitGuide(root, whole);
    await split(root);
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual([]);
  });

  it("stay when one commit took the index and moved it", async () => {
    const root = await moved();
    await split(root);
    git(root, "mv", "docs/guide.md", "docs/handbook.md");
    await write(root, "docs/handbook.md", INDEX);
    git(root, "commit", "--quiet", "--all", "-m", "docs: take the split under another name");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("stay once a commit took an index its author had changed", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, "# Our guide\n\n1. [First](guide/first.md 'one')\n");
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("stay while the history that could show such a commit is cut off", async () => {
    const root = await moved();
    await split(root);
    await commitGuide(root, OWN);
    const head = git(root, "rev-parse", "HEAD").trim();
    await writeFile(join(root, ".git/shallow"), `${head}\n`);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    await rm(join(root, ".git/shallow"));
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
  });

  it("stay while the waiting index was edited so that it names none of them", async () => {
    const root = await moved();
    await split(root);
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nIn parts.\n");
    await harvestOnly(root, location);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("leave when a proposal for the rewritten source waits beside the ended split", async () => {
    const root = await moved();
    await split(root);
    await giveToAnotherCheckout(root, "docs/guide.md");
    await commitGuide(root, OWN);
    const location = await sync(root);
    // The other checkout may still offer its index, so its parts stay stored.
    expect(await partsIn(location.viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    await writeFile(join(location.viewRoot, "docs/guide.md"), `${OWN}\nCorrected.\n`);
    await harvestOnly(root, location);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
  });

  it("stay once a commit took a split that removed its source", async () => {
    const root = await moved();
    await split(root, null);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    git(root, "rm", "--quiet", "docs/guide.md");
    git(root, "commit", "--quiet", "-m", "docs: take the split");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
    await write(root, "docs/guide.md", OWN);
    git(root, "add", "docs/guide.md");
    git(root, "commit", "--quiet", "-m", "docs: write a new guide");
    expect(await partsIn((await sync(root)).viewRoot)).toEqual(Object.keys(PARTS));
  });

  it("go with the removal of the source once a commit rewrote it instead", async () => {
    const root = await moved();
    await split(root, null);
    await commitGuide(root, OWN);
    expect(await partsIn((await sync(root)).viewRoot)).toEqual([]);
    expect(await proposedPaths(root)).toEqual([]);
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
    const { undoneSplits } = await withStore(root, (store) =>
      knowledgeStoreViewBase(root, store, head),
    );
    // The source's proposal comes first, so no withdrawal leaves it without its parts.
    expect(undoneSplits.withdrawable.map((proposal) => proposal.path)).toEqual([
      "docs/guide.md",
      ...Object.keys(PARTS),
    ]);
    await giveToAnotherCheckout(root, "docs/guide/first.md");
    expect(
      await withStore(root, (store) => withdrawUndoneSplits(store, undoneSplits.withdrawable)),
    ).toBe(false);
    expect(await proposedPaths(root)).toEqual(["docs/guide.md", ...Object.keys(PARTS)]);
    await sync(root);
    expect(await proposedPaths(root)).toEqual(["docs/guide/first.md"]);
  });

  it("are withdrawn again when the very same proposals were stored again", async () => {
    const root = await moved();
    await split(root);
    const stored = await proposals(root);
    const withdraw = () => withStore(root, (store) => withdrawUndoneSplits(store, stored));
    expect(await withdraw()).toBe(true);
    expect(await proposedPaths(root)).toEqual([]);
    await storeProposals(root, "again", stored.map(proposalOf));
    expect((await proposals(root)).map((proposal) => proposal.itemContentHash)).toEqual(
      stored.map((proposal) => proposal.itemContentHash),
    );
    expect(await withdraw()).toBe(true);
    expect(await proposedPaths(root)).toEqual([]);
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

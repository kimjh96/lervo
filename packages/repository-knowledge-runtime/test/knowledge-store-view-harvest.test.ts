// What a harvest of the knowledge store view stores and proposes.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  applyCommittedKnowledgeEffect,
  knowledgeEffectPreflight,
} from "../src/knowledge-effect-guard.js";
import { declineDocumentProposal } from "../src/knowledge-proposal-lifecycle.js";
import { readDocumentProposals } from "../src/knowledge-store-document-proposal.js";
import { readKnowledgeItemPaths } from "../src/knowledge-store-item-paths.js";
import { runConvergenceInKnowledgeStoreView } from "../src/knowledge-store-view-convergence.js";
import {
  harvestKnowledgeStoreView,
  planKnowledgeStoreViewHarvest,
  writeKnowledgeStoreViewHarvest,
} from "../src/knowledge-store-view-harvest.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import {
  activateEventWriter,
  isolateKnowledgeStoreState,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, rulePath, write } from "./knowledge-store-migration-fixture.js";
import {
  exists,
  GUIDE,
  GUIDE_MOVE,
  harvest,
  harvestOnly,
  LAYOUT_MOVED,
  moved,
  now,
  proposalEnds,
  proposals,
  RECORD,
  record,
  storeProposal,
  sync,
} from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

describe("the harvest of the knowledge store view", () => {
  it("stores a verified change as one proposal and one item, and proposes it only once", async () => {
    const root = await moved();
    const location = await sync(root);
    const rewritten = "# Guide\n\nNew first line.\n\nOld second line.\n";
    await writeFile(join(location.viewRoot, "docs/guide.md"), rewritten);
    await writeFile(join(location.viewRoot, RECORD), record("2"));
    const extra = ".lervo/knowledge/source-lineage/cd/lineage.json";
    await write(location.viewRoot, extra, '{"lineage":2}\n');
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      proposals: 1,
      items: 2,
      skipped: 0,
    });
    const [proposal] = await proposals(root);
    expect(proposal).toMatchObject({
      path: "docs/guide.md",
      baseHash: sha256(GUIDE),
      kinds: ["normalization"],
      text: rewritten,
    });
    await withStore(root, async (store) => {
      const ledger = readKnowledgeStore(store);
      const paths = await readKnowledgeItemPaths(store, ledger);
      expect([...paths.values()]).toEqual(expect.arrayContaining([RECORD, extra]));
      expect(
        store.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
          .map((event) => event.payload),
      ).toEqual([
        expect.objectContaining({
          kind: "normalization",
          state: "stored",
          documentPathDigest: sha256("docs/guide.md"),
        }),
      ]);
    });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
    // The next turn starts from what the store now holds: the view stays, nothing is proposed again.
    const head = git(location.viewRoot, "rev-parse", "HEAD");
    expect(await harvest(root)).toEqual({ status: "unchanged" });
    expect(git(location.viewRoot, "rev-parse", "HEAD")).toBe(head);
    expect(await proposals(root)).toHaveLength(1);
  });

  it("counts a change it may not store beside the ones it stores", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nRewritten.\n");
    await writeFile(join(location.viewRoot, rulePath), "{}\n");
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      proposals: 1,
      skipped: 1,
    });
  });

  it("applies a lifecycle effect in the detached view and harvests it as proposals", async () => {
    const root = await moved();
    const location = await sync(root);
    // The view is detached by design; the owner's base-branch rule (ADR-0610) never holds it.
    expect(await knowledgeEffectPreflight(location.viewRoot, ["docs/guide.md", LAYOUT_MOVED])).toBe(
      null,
    );
    const effect = await applyCommittedKnowledgeEffect({
      repositoryRoot: location.viewRoot,
      writes: GUIDE_MOVE,
      generated: true,
      notice: {
        effect: "repository_layout",
        planId: "klayout_view",
        reason: "moved 1 document",
        crossCheck: "not required",
      },
      apply: async () => {
        await mkdir(join(location.viewRoot, "docs/guides"), { recursive: true });
        await rename(
          join(location.viewRoot, "docs/guide.md"),
          join(location.viewRoot, LAYOUT_MOVED),
        );
      },
    });
    expect(effect.commit).toEqual({ status: "not_committed", reason: "store_view" });
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", proposals: 2 });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
  });

  it("applies a layout effect in the view once: later turns find it current and add no proposal", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let applied = 0;
    // One lifecycle turn: the layout plan is current once the guide sits at its new path, as the
    // view's base holds it after harvest; otherwise the move applies through the effect guard.
    const layoutTurn = () =>
      runConvergenceInKnowledgeStoreView(
        storage,
        async (viewStorage) => {
          const view = viewStorage.paths.repositoryRoot;
          if (!(await exists(join(view, "docs/guide.md")))) return { state: "idle" } as never;
          const paths = ["docs/guide.md", LAYOUT_MOVED];
          expect(await knowledgeEffectPreflight(view, paths)).toBeNull();
          await applyCommittedKnowledgeEffect({
            repositoryRoot: view,
            writes: GUIDE_MOVE,
            generated: true,
            notice: {
              effect: "repository_layout",
              planId: "klayout_view",
              reason: "moved 1 document",
              crossCheck: "not required",
            },
            apply: async () => {
              applied += 1;
              await mkdir(join(view, "docs/guides"), { recursive: true });
              await rename(join(view, "docs/guide.md"), join(view, LAYOUT_MOVED));
            },
          });
          return { state: "idle" } as never;
        },
        now,
      );
    try {
      expect((await layoutTurn())?.harvest).toMatchObject({ status: "stored", proposals: 2 });
      const first = (await proposals(root)).map((proposal) => proposal.itemId).sort();
      expect(first).toHaveLength(2);
      // The view moved to the store's base, which applies the pending proposals: the layout is
      // current there, so neither of the next two turns applies it again or adds a proposal.
      expect((await layoutTurn())?.harvest).toEqual({ status: "unchanged" });
      expect((await layoutTurn())?.harvest).toEqual({ status: "unchanged" });
      expect(applied).toBe(1);
      expect((await proposals(root)).map((proposal) => proposal.itemId).sort()).toEqual(first);
      expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
    } finally {
      await storage.close();
    }
  });

  it("keeps this checkout's proposal beside a new one when a commit moves the base", async () => {
    const root = await moved();
    let location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nProposed.\n");
    await write(location.viewRoot, "docs/untracked-result.md", "# Left over\n");
    await harvestOnly(root, location);
    const committed = "# Guide\n\nCommitted by a person.\n";
    await writeFile(join(root, "docs/guide.md"), committed);
    git(root, "commit", "--quiet", "-am", "docs: edit the guide");
    location = await sync(root);
    // The base moved: the view holds the new commit, and a result the store holds is back as base.
    expect(await readFile(join(location.viewRoot, "docs/guide.md"), "utf8")).toBe(committed);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nProposed again.\n");
    await harvestOnly(root, location);
    // The one the commit overtook stays until it is judged (ADR-1181), so none is lost unread.
    const kept = (await proposals(root)).filter((proposal) => proposal.path === "docs/guide.md");
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ baseHash: sha256(GUIDE), text: "# Guide\n\nProposed.\n" }),
        expect.objectContaining({
          baseHash: sha256(committed),
          text: "# Guide\n\nProposed again.\n",
        }),
      ]),
    );
  });

  it.each([
    ["returned", GUIDE],
    ["declined_before", "# Guide\n\nDeclined.\n"],
  ])("ends a proposal as %s with its bytes and its reason", async (reasonCode, text) => {
    const root = await moved();
    await activateEventWriter(root, 35);
    const guide = async (content: string) => {
      const location = await sync(root);
      await writeFile(join(location.viewRoot, "docs/guide.md"), content);
      await harvestOnly(root, location);
    };
    if (reasonCode === "declined_before") {
      await guide(text);
      await withStore(root, async (store) => {
        const [proposal] = await readDocumentProposals(store, readKnowledgeStore(store));
        await declineDocumentProposal(store, {
          proposal: proposal!,
          sessionDigest: sha256("session"),
          reasonCode: "incorrect",
          now: now(),
        });
      });
    }
    const proposed = "# Guide\n\nProposed.\n";
    await guide(proposed);
    await guide(text);
    expect(await proposals(root)).toEqual([]);
    expect(await proposalEnds(root)).toEqual([
      expect.objectContaining({
        documentPathDigest: sha256("docs/guide.md"),
        baseHash: sha256(GUIDE),
        contentHash: sha256(proposed),
        reasonCode,
      }),
    ]);
  });

  it("holds the harvest on a checkout whose event writer is below schema 21", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nChanged.\n");
    expect(
      await withStore(root, (store) =>
        harvestKnowledgeStoreView({
          location,
          storage: { ...store, writableEventSchemaVersion: 20 },
          now,
        }),
      ),
    ).toEqual({ status: "held", reason: "knowledge_writer_upgrade_pending" });
  });

  it("leaves a group another writer changed since it was read, and derives it again on top", async () => {
    const root = await moved();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine.\n");
    const plan = await withStore(root, (store) =>
      planKnowledgeStoreViewHarvest({ location, storage: store, now }),
    );
    // Another checkout on the same commit stores its proposal for the same document first.
    await storeProposal(root, "# Guide\n\nTheirs.\n");
    expect(
      await withStore(root, (store) =>
        writeKnowledgeStoreViewHarvest({ storage: store, plan, now }),
      ),
    ).toMatchObject({ status: "stored", raced: 1, proposals: 0 });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nTheirs.\n" }),
    ]);
    // The view moves to the other writer's proposal, where convergence derives its change again.
    expect(await readFile(join((await sync(root)).viewRoot, "docs/guide.md"), "utf8")).toBe(
      "# Guide\n\nTheirs.\n",
    );
  });

  it("never overwrites a proposal another writer changed after the view's base applied it", async () => {
    const root = await moved();
    let location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine.\n");
    await harvest(root);
    location = await sync(root);
    // Between turns, another checkout on the same commit replaces the proposal.
    await storeProposal(root, "# Guide\n\nTheirs.\n");
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nMine, again.\n");
    expect(await harvestOnly(root, location)).toMatchObject({ status: "stored", raced: 1 });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nTheirs.\n" }),
    ]);
  });

  it("reads the base's proposal hashes again when another writer rewrites one with the same content", async () => {
    const root = await moved();
    let location = await sync(root);
    const text = "# Guide\n\nShared.\n";
    await writeFile(join(location.viewRoot, "docs/guide.md"), text);
    await harvest(root);
    // Another checkout stores the same bytes under its own digest: the item hash changes, the
    // document does not, and the view must still harvest its next change instead of racing.
    await storeProposal(root, text);
    location = await sync(root);
    await writeFile(join(location.viewRoot, "docs/guide.md"), "# Guide\n\nShared, then mine.\n");
    expect(await harvestOnly(root, location)).toMatchObject({
      status: "stored",
      raced: 0,
      proposals: 1,
    });
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide\n\nShared, then mine.\n" }),
    ]);
  });
});

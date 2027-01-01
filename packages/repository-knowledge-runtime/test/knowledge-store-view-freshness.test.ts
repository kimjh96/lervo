// The freshness and convergence stages in the knowledge store view, and what they keep.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import {
  type DocumentFreshnessCandidateV1,
  measureProcessCost,
  observeDocumentFreshnessFindings,
  sha256,
} from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import { writeFreshnessCandidate } from "../src/freshness-state-store.js";
import { routeVerifiedFreshness } from "../src/freshness-store-proposal.js";
import { runDocumentFreshnessCycleByWriteRoute } from "../src/freshness-write-route.js";
import { runConvergenceInKnowledgeStoreView } from "../src/knowledge-store-view-convergence.js";
import { knowledgeStoreViewBaseOf } from "../src/knowledge-store-view-location.js";
import { inspectSetAsidePrivateRecords } from "../src/private-record-set-aside-inspection.js";
import { isolateKnowledgeStoreState } from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import { GUIDE, harvestOnly, moved, now, proposals, sync } from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

describe("freshness and convergence in the knowledge store view", () => {
  it("names private records kept aside in the view, by their absolute paths", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const at = Date.now() - 1_000;
    const file = `freshness-cycle.json.json.${at}`;
    await write(viewRoot, `.lervo/state/knowledge/set-aside/${file}`, "{broken");
    await write(root, `.lervo/state/knowledge/set-aside/growth.json.size.${at - 1}`, "x");
    expect(await inspectSetAsidePrivateRecords(root, new Date())).toEqual([
      expect.objectContaining({ path: ".lervo/state/knowledge/growth.json", reason: "size" }),
      {
        path: join(viewRoot, ".lervo/state/knowledge/freshness-cycle.json"),
        keptAt: join(viewRoot, ".lervo/state/knowledge/set-aside", file),
        reason: "json",
        at: new Date(at).toISOString(),
      },
    ]);
  });

  it("finds a branch's commit once the default branch holds it, not while it is checked out", async () => {
    const root = await moved({ scannable: true });
    const look = async () => {
      const { viewRoot } = await sync(root);
      const observed = await observeDocumentFreshnessFindings({
        repositoryRoot: viewRoot,
        now: new Date(),
        assembledCommit: await knowledgeStoreViewBaseOf(viewRoot),
        agentCheckout: root,
      });
      return observed.findings.map((finding) => finding.documentPath);
    };
    await write(root, "src/runtime.ts", "export const alive = true;\n");
    await write(root, "docs/runtime.md", "# Runtime\n\nThe runtime is `src/runtime.ts`.\n");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "start");
    git(root, "push", "--quiet", "origin", "main");
    // The first look records only where it starts.
    expect(await look()).toEqual([]);
    git(root, "checkout", "--quiet", "-b", "feature");
    await write(root, "src/runtime.ts", "export const alive = false;\n");
    git(root, "commit", "--quiet", "-am", "change the runtime");
    expect(await look()).toEqual([]);
    git(root, "checkout", "--quiet", "main");
    git(root, "merge", "--quiet", "--ff-only", "feature");
    expect(await look()).toEqual(["docs/runtime.md"]);
  });

  it("keeps freshness and convergence changes to one document, in either order", async () => {
    const root = await moved();
    const viewPath = (location: { viewRoot: string }) => join(location.viewRoot, "docs/guide.md");
    // Freshness applies in the view as it does under repository authority; its record names the
    // bytes it applied, which tells harvest the change is freshness's.
    const freshnessApplies = async (location: { viewRoot: string }, text: string) => {
      await writeFile(viewPath(location), text);
      await writeFreshnessCandidate(location.viewRoot, {
        schemaVersion: 1,
        hunks: [],
        candidateId: `kfresh_${sha256(text).slice(7, 31)}`,
        documentPath: "docs/guide.md",
        appliedHash: sha256(text),
        state: "applied",
        updatedAt: now().toISOString(),
      } as unknown as DocumentFreshnessCandidateV1);
    };
    // Convergence first, then freshness on what the view now holds.
    let location = await sync(root);
    await writeFile(viewPath(location), "# Guide\n\nNew first line.\n\nOld second line.\n");
    await harvestOnly(root, location);
    location = await sync(root);
    expect(await readFile(viewPath(location), "utf8")).toBe(
      "# Guide\n\nNew first line.\n\nOld second line.\n",
    );
    await freshnessApplies(location, "# Guide\n\nNew first line.\n\nFresh second line.\n");
    // Another candidate that does not read is kept aside; the change is still freshness's.
    const broken = `.lervo/state/knowledge/freshness-candidates/ff/kfresh_${"f".repeat(24)}.json`;
    await write(location.viewRoot, broken, "{broken");
    await harvestOnly(root, location);
    expect(await inspectSetAsidePrivateRecords(root, new Date())).toEqual([
      expect.objectContaining({ path: join(location.viewRoot, broken), reason: "json" }),
    ]);
    expect(await proposals(root)).toEqual([
      expect.objectContaining({
        baseHash: sha256(GUIDE),
        kinds: ["canonicalization", "freshness"],
        text: "# Guide\n\nNew first line.\n\nFresh second line.\n",
      }),
    ]);
    // Then convergence again, on top of freshness's change.
    location = await sync(root);
    await writeFile(viewPath(location), "# Guide v2\n\nNew first line.\n\nFresh second line.\n");
    await harvestOnly(root, location);
    expect(await proposals(root)).toEqual([
      expect.objectContaining({ text: "# Guide v2\n\nNew first line.\n\nFresh second line.\n" }),
    ]);
  });

  it("runs freshness in the view under store authority, and not at all below writer 21", async () => {
    const root = await moved();
    const location = await sync(root);
    const candidate = { candidateId: `kfresh_${"1".repeat(24)}` } as DocumentFreshnessCandidateV1;
    const viewStorage = await openProjectStorage(location.viewRoot);
    const checkout = await openProjectStorage(root);
    try {
      // In the view freshness applies its edit, and harvest proposes it.
      expect(await routeVerifiedFreshness({ storage: viewStorage, now }, candidate)).toBeNull();
      // In the checkout itself it never writes; the candidate waits unchanged.
      expect(await routeVerifiedFreshness({ storage: checkout, now }, candidate)).toBe(candidate);
      const lagging = { ...checkout, writableEventSchemaVersion: 20 } as typeof checkout;
      expect(
        await runDocumentFreshnessCycleByWriteRoute({
          context: { storage: lagging, now } as never,
        }),
      ).toEqual({ status: "yielded" });
    } finally {
      await viewStorage.close();
      await checkout.close();
    }
  });

  it("names what a check that gives way had done, up to the scan it was cut in", async () => {
    const root = await moved({ scannable: true });
    await sync(root);
    await write(root, "docs/later.md", "# Later\n\nA later page.\n");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "move the base");
    git(root, "push", "--quiet", "origin", "main");
    const storage = await openProjectStorage(root);
    // The question whether something waits comes each second; a scan this small ends before that.
    const every = globalThis.setInterval;
    const soon = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(((ask: () => void) => every(ask, 1)) as typeof setInterval);
    try {
      const { cost } = await measureProcessCost(async () => {
        await expect(
          runDocumentFreshnessCycleByWriteRoute({
            context: { storage, now, yieldToUpgrade: async () => true } as unknown as Parameters<
              typeof runDocumentFreshnessCycleByWriteRoute
            >[0]["context"],
          }),
        ).rejects.toMatchObject({ code: "knowledge_capacity_unavailable" });
      });
      const names = Object.keys(cost.scopes);
      expect(names).toEqual(
        expect.arrayContaining([
          "view_sync",
          "view_sync/harvest",
          "view_sync/base",
          "view_sync/files",
          "fence",
          "candidates",
          "observe",
          "observe/lint",
        ]),
      );
      expect(names).not.toContain("observe/questions");
      expect(names).not.toContain("findings");
    } finally {
      soon.mockRestore();
      await storage.close();
    }
  });

  it("keeps freshness's change through the next turns: harvest, freshness, harvest", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let viewRoot = "";
    const turn = (change?: (view: string) => Promise<void>) =>
      runConvergenceInKnowledgeStoreView(
        storage,
        async (viewStorage) => {
          viewRoot = viewStorage.paths.repositoryRoot;
          await change?.(viewRoot);
          return { state: "idle" } as never;
        },
        now,
      );
    try {
      const canonical = "# Guide\n\nNew first line.\n\nOld second line.\n";
      const fresh = "# Guide\n\nNew first line.\n\nFresh second line.\n";
      expect(
        (await turn((view) => writeFile(join(view, "docs/guide.md"), canonical)))?.harvest,
      ).toMatchObject({ status: "stored", proposals: 1 });
      // Freshness runs after convergence in the same worker cycle, in the view moved to the store.
      expect(await readFile(join(viewRoot, "docs/guide.md"), "utf8")).toBe(canonical);
      await writeFile(join(viewRoot, "docs/guide.md"), fresh);
      // The next turn harvests freshness's change before it moves; the one after changes nothing.
      await turn();
      expect((await turn())?.harvest).toEqual({ status: "unchanged" });
      expect(await proposals(root)).toEqual([expect.objectContaining({ text: fresh })]);
    } finally {
      await storage.close();
    }
  });
});

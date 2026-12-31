import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { releaseFreshnessResults } from "../src/freshness-result-release.js";
import type { runDocumentFreshnessCycle } from "../src/freshness-stage.js";
import { listFreshnessCandidates, writeFreshnessCandidate } from "../src/freshness-state-store.js";
import {
  MAINTENANCE_OBSERVATION_PATH,
  recordMaintenanceObservation,
} from "../src/maintenance-observation.js";
import { makePreparationDue } from "./preparation-due.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { minutesAhead, testNow } from "./utc-day-clock.js";

// The route, the view's registration, and its sync are the store's own contracts, tested with the
// store. Here the fixture repository stands in for the view the store would hand out.
const store = vi.hoisted(() => ({
  view: false,
  cycles: [] as Array<Parameters<typeof runDocumentFreshnessCycle>[0]>,
}));
vi.mock("../src/knowledge-store-view-location.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-view-location.js")>()),
  knowledgeStoreViewOf: async (root: string) =>
    store.view ? { projectId: "prj_view", checkoutRoot: root } : null,
}));
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({ route: store.view ? "store" : "repository" }),
}));
vi.mock("../src/knowledge-store-view-convergence.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-view-convergence.js")>()),
  syncedKnowledgeStoreView: async (storage: unknown) => ({ storage }),
}));
vi.mock("../src/freshness-stage.js", async (original) => {
  const actual = await original<typeof import("../src/freshness-stage.js")>();
  return {
    ...actual,
    runDocumentFreshnessCycle: async (
      ...args: Parameters<typeof actual.runDocumentFreshnessCycle>
    ) => {
      store.cycles.push(args[0]);
      return actual.runDocumentFreshnessCycle(...args);
    },
  };
});

const fixtures: FreshnessFixture[] = [];
beforeEach(() => {
  store.view = false;
  store.cycles = [];
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const README = [
  "# Repository",
  "",
  "This repository holds the trading research code, its documents, and the scripts that run it.",
  "Each version keeps its own guide, and the newest guide describes the current schedule.",
  "",
  "Read the [v2 guide](v2/README.md).",
  "",
  "Learning runs every 6 hours.",
  "",
  "Questions about the layout go to the repository documents before the code.",
  "",
].join("\n");
const LINK = {
  before: "[v2 guide](v2/README.md)",
  after: "[v4 guide](v4/README.md)",
  evidencePaths: ["v4/README.md"],
};
const STATEMENT = {
  before: "Learning runs every 6 hours.",
  after: "Learning now runs on a fixed schedule.",
  evidencePaths: ["v4/README.md"],
};
const EDITED = README.replace(LINK.before, LINK.after).replace(STATEMENT.before, STATEMENT.after);

/** A user-owned `README.md` whose v2 guide was replaced by v4. */
async function setup(entry: { crossCheck?: "agree" | "disagree" } = {}) {
  const f = await freshnessFixture();
  fixtures.push(f);
  await f.write("v2/README.md", "# v2\n\nLearning runs every 6 hours.\n");
  await f.write("README.md", README);
  await f.commit("add v2 and the readme");
  await f.remove("v2");
  await f.write("v4/README.md", "# v4\n\nLearning runs daily at 00:40 UTC.\n");
  await f.commit("replace v2 with v4");
  await f.plan({ "README.md": { operation: "edit", hunks: [LINK, STATEMENT], ...entry } });
  return f;
}

describe("user-owned freshness edits in the knowledge store view (ADR-0687)", () => {
  it("applies the edit once its cross-checks agree", { timeout: 120_000 }, async () => {
    store.view = true;
    const f = await setup();
    await f.cycle(minutesAhead(1));
    await f.cycle(minutesAhead(2));
    const [candidate] = await listFreshnessCandidates(f.root);
    expect(candidate).toMatchObject({ state: "applied", crossCheck: "agreement" });
    expect(await f.read("README.md")).toBe(EDITED);
    // A user-owned statement needs two agreements before anything is proposed.
    expect((await f.providerCalls()).map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_cross_check",
      "document_freshness_cross_check",
    ]);
  });

  it("rests once nothing in the view changed", { timeout: 120_000 }, async () => {
    store.view = true;
    const f = await setup();
    await f.cycle(minutesAhead(1));
    await f.cycle(minutesAhead(2));
    await f.cycle(minutesAhead(3));
    expect(await f.cycle(minutesAhead(4))).toEqual({ status: "unchanged" });
  });

  it(
    "makes an applied edit again once the view's files went back without it",
    { timeout: 120_000 },
    async () => {
      store.view = true;
      const f = await setup();
      const base = (await f.git(["rev-parse", "HEAD"])).trim();
      await f.cycle(minutesAhead(1));
      await f.cycle(minutesAhead(2));
      expect(await f.read("README.md")).toBe(EDITED);
      const now = new Date(minutesAhead(3));
      await releaseFreshnessResults({ storage: f.storage, paths: ["docs/other.md"], now });
      expect(await listFreshnessCandidates(f.root)).toEqual([
        expect.objectContaining({ state: "applied" }),
      ]);
      await releaseFreshnessResults({ storage: f.storage, paths: ["README.md"], now });
      await f.git(["checkout", "--quiet", "--detach", "--force", base]);
      expect(await f.read("README.md")).toBe(README);
      await f.cycle(minutesAhead(4));
      await f.cycle(minutesAhead(5));
      expect(await f.read("README.md")).toBe(EDITED);
      expect(
        (await listFreshnessCandidates(f.root)).map(({ state, appliedHash }) => [
          state,
          appliedHash === null,
        ]),
      ).toEqual([
        ["applied", false],
        ["superseded", true],
      ]);
    },
  );

  it(
    "applies an agreed edit that an earlier version returned to a suggestion",
    { timeout: 120_000 },
    async () => {
      store.view = true;
      const f = await setup();
      await f.cycle(minutesAhead(1), "prepare");
      const [prepared] = await listFreshnessCandidates(f.root);
      expect(prepared).toMatchObject({
        state: "verified",
        crossCheck: "agreement",
        userOwnedBytes: "proposed",
      });
      // What a version before ADR-0909 stores for it: it keeps the field it does not know.
      await writeFreshnessCandidate(f.root, { ...prepared!, state: "suggested" });
      await f.cycle(minutesAhead(2));
      expect(await listFreshnessCandidates(f.root)).toEqual([
        expect.objectContaining({ candidateId: prepared!.candidateId, state: "applied" }),
      ]);
      expect(await f.read("README.md")).toBe(EDITED);
    },
  );

  it("writes nothing when the cross-check disagrees", { timeout: 120_000 }, async () => {
    store.view = true;
    const f = await setup({ crossCheck: "disagree" });
    await f.cycle(minutesAhead(1));
    expect(await listFreshnessCandidates(f.root)).toEqual([
      expect.objectContaining({ state: "rejected" }),
    ]);
    expect(await f.read("README.md")).toBe(README);
  });

  it(
    "drafts a suggestion an earlier version stored again, and checks it before applying",
    { timeout: 120_000 },
    async () => {
      const f = await setup();
      await f.cycle(minutesAhead(1));
      const [stored] = await listFreshnessCandidates(f.root);
      expect(stored).toMatchObject({ state: "suggested" });
      expect(await f.read("README.md")).toBe(README);
      store.view = true;
      await f.cycle(minutesAhead(2));
      await f.cycle(minutesAhead(3));
      // The suggestion was never checked, so it kept no check input to retry with.
      const candidates = await listFreshnessCandidates(f.root);
      expect(candidates.find((item) => item.candidateId === stored!.candidateId)).toMatchObject({
        state: "superseded",
      });
      expect(
        candidates
          .filter((item) => item.candidateId !== stored!.candidateId)
          .map((item) => item.state),
      ).toEqual(["applied"]);
      expect(await f.read("README.md")).toBe(EDITED);
      expect(
        (await f.providerCalls()).filter((call) => call.task === "document_freshness_cross_check"),
      ).toHaveLength(2);
    },
  );
});

describe("the reserved freshness cycle beside convergence work", () => {
  /** The effects of the reserved cycle when convergence last left `state`; `null`: unknown. */
  async function reservedEffects(
    f: FreshnessFixture,
    state: KnowledgeConvergenceStatus["state"] | null,
  ) {
    if (state === null) await f.remove(MAINTENANCE_OBSERVATION_PATH);
    else
      await recordMaintenanceObservation({
        root: f.root,
        projectId: f.storage.manifest.projectId,
        status: {
          transport: "ready",
          state,
          outstanding: 1,
          oldestAgeMilliseconds: 0,
          activeStage: null,
          reason: null,
          debtCounts: { canonicalization: 0, normalization: 1, lifecycle: 0, historical: 0 },
          lastVerifiedCurrency: null,
        } as KnowledgeConvergenceStatus,
        source: "worker",
        owner: null,
        baselineCurrent: true,
        now: new Date(testNow()),
      });
    await makePreparationDue(f.root);
    store.cycles = [];
    await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      shouldYield: async () => true,
    });
    return store.cycles[0]?.effects;
  }

  it("applies in the store view while work is queued", { timeout: 120_000 }, async () => {
    store.view = true;
    const f = await setup();
    expect(await reservedEffects(f, "queued")).toBe("apply");
  });

  it(
    "only prepares in the store view while a stage is in flight or the state is unknown",
    { timeout: 120_000 },
    async () => {
      store.view = true;
      const f = await setup();
      for (const state of ["running", "recovery_required", null] as const)
        expect(await reservedEffects(f, state), String(state)).toBe("prepare");
    },
  );

  it(
    "runs no cycle in a repository that has not moved to the store (ADR-0708)",
    { timeout: 120_000 },
    async () => {
      const f = await setup();
      const head = await f.git(["rev-parse", "HEAD"]);
      expect(await reservedEffects(f, "current")).toBeUndefined();
      expect(await f.providerCalls()).toEqual([]);
      expect(await f.read("README.md")).toBe(README);
      expect(await f.git(["rev-parse", "HEAD"])).toBe(head);
    },
  );
});

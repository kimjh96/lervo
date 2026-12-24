import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { runBackLinkStep } from "../src/back-link-step.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { KNOWLEDGE_STORE_VIEW_DIRECTORY } from "../src/knowledge-store-view-location.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

// The route and the view sync are the store's own contracts, tested with the store; here they
// only decide which branch of the step runs and which storage it writes. The fixture repository is
// itself a view; `store` without a `view` is a store authority whose view this writer could not
// sync, `held` is one whose event writer is older than the store, and `null` is a store that did
// not read.
const route = vi.hoisted(() => ({
  route: "view" as "view" | "store" | "held" | "repository" | null,
  view: null as ProjectStorage | null,
}));
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => {
    if (route.route === null) throw new Error("the store does not read");
    return { route: route.route };
  },
}));
vi.mock("../src/knowledge-store-view-convergence.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-view-convergence.js")>()),
  syncedKnowledgeStoreView: async () => (route.view === null ? null : { storage: route.view }),
}));
// A relation-web rebuild that fails, and a step that throws inside the worker cycle.
const faults = vi.hoisted(() => ({ webRebuild: false, step: false }));
vi.mock("@lervo/repository-knowledge", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    refreshRelationWeb: async (...args: Parameters<typeof actual.refreshRelationWeb>) =>
      faults.webRebuild
        ? { status: "stale", code: "relation_web_stale", message: "rebuild failed", web: null }
        : actual.refreshRelationWeb(...args),
  };
});
vi.mock("../src/back-link-step.js", async (original) => {
  const actual = await original<typeof import("../src/back-link-step.js")>();
  return {
    ...actual,
    runBackLinkStep: async (...args: Parameters<typeof actual.runBackLinkStep>) => {
      if (faults.step) throw new Error("back-link step fault");
      return actual.runBackLinkStep(...args);
    },
  };
});

const fixtures: FreshnessFixture[] = [];
beforeEach(() => {
  route.route = "view";
  route.view = null;
  faults.webRebuild = false;
  faults.step = false;
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const BODY =
  "\n## Decision\n\n" + "The decision holds on every host for every repository.\n".repeat(6);
const BASE = "docs/specs/decisions/0001-base.md";
const BASE_CONTENT = `# ADR-0001: Base\n\nStatus: \`accepted\`\nDecision date: 2026-11-01\n${BODY}`;
const AMEND = "docs/specs/decisions/0002-amend.md";
const AMEND_CONTENT = `# ADR-0002: Amend\n\nStatus: \`accepted\`\nAmends: [ADR-0001](0001-base.md)\n${BODY}`;
const LINE = "Amended by: [ADR-0002](0002-amend.md)\n";
const POLICY = ".lervo/knowledge/policy.yaml";

async function setup(policy?: (policy: Record<string, unknown>) => Record<string, unknown>) {
  const f = await freshnessFixture();
  fixtures.push(f);
  await f.write(BASE, BASE_CONTENT);
  await f.write(AMEND, AMEND_CONTENT);
  // The fixture writes the policy as one JSON line, which YAML reads as a flow mapping.
  if (policy !== undefined)
    await f.write(
      POLICY,
      JSON.stringify(policy(JSON.parse(await f.read(POLICY)) as Record<string, unknown>)),
    );
  await f.commit("docs: decisions");
  const now = new Date(testNow());
  const step = (state: KnowledgeConvergenceStatus["state"], storage: ProjectStorage = f.storage) =>
    runBackLinkStep({ storage, now: () => now, convergence: { state } });
  return { f, step };
}

const git = (root: string, args: string[]): string =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

/** A synced knowledge store view of the checkout, which the store authority writes through. */
async function storeView(f: FreshnessFixture): Promise<string> {
  const checkout = await realpath(f.root);
  const directory = resolve(checkout, KNOWLEDGE_STORE_VIEW_DIRECTORY);
  const view = resolve(directory, "tree");
  await mkdir(directory, { recursive: true });
  git(checkout, ["worktree", "add", "-q", "--detach", view, "HEAD"]);
  await writeFile(
    resolve(directory, "view.json"),
    `${JSON.stringify({ schemaVersion: 1, checkoutRoot: checkout, viewRoot: view, baseCommit: null, baseDigest: null, baseProposals: {} })}\n`,
  );
  await mkdir(resolve(view, ".lervo/knowledge"), { recursive: true });
  await copyFile(
    resolve(checkout, CONVERGENCE_DELEGATION_PATH),
    resolve(view, CONVERGENCE_DELEGATION_PATH),
  );
  route.route = "store";
  route.view = { ...f.storage, paths: resolveProjectPaths(view) };
  return view;
}

describe("the back-link step (ADR-0852 section 7)", () => {
  it(
    "builds the relation web itself and, in a view, writes the line once",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      // No freshness observation stored a web: the step rebuilds it and writes the line.
      expect(await step("current")).toEqual({
        status: "completed",
        appliedCount: 1,
        remaining: false,
      });
      expect(await f.read(BASE)).toContain(LINE);
      // The web is behind only the step's own commit; it is rebuilt and nothing is proposed again.
      expect(await step("current")).toEqual({
        status: "completed",
        appliedCount: 0,
        remaining: false,
      });
    },
  );

  it(
    "under store authority writes in the view while a stage is queued, never while one runs",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      const view = await storeView(f);
      const base = git(view, ["rev-parse", "HEAD"]);

      expect(await step("running")).toEqual({ status: "yielded" });
      // A stage whose transaction waits for recovery is still in flight.
      expect(await step("recovery_required")).toEqual({ status: "yielded" });
      expect(await readFile(resolve(view, BASE), "utf8")).toBe(BASE_CONTENT);
      // The apply in the view is a proposal for harvest, so a queued stage does not hold it back.
      expect(await step("queued")).toEqual({
        status: "completed",
        appliedCount: 1,
        remaining: false,
      });
      expect(await readFile(resolve(view, BASE), "utf8")).toContain(LINE);
      expect(git(view, ["rev-parse", "HEAD"])).toBe(base);
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
    },
  );

  it(
    "writes nothing in a repository that has not moved, or whose store does not read (ADR-0708)",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      const head = git(f.root, ["rev-parse", "HEAD"]);
      route.route = "repository";
      expect(await step("current")).toEqual({
        status: "unavailable",
        code: "knowledge_store_migration_pending",
      });
      route.route = null;
      expect(await step("current")).toEqual({
        status: "unavailable",
        code: "knowledge_store_unreadable",
      });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      expect(git(f.root, ["rev-parse", "HEAD"])).toBe(head);
    },
  );

  it(
    "under store authority without a synced view yields and leaves the checkout unchanged",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      const head = git(f.root, ["rev-parse", "HEAD"]);
      // Only the view carries a store proposal; the owner's checkout is never the fallback, also
      // where this checkout's event writer is older than the store.
      for (const authority of ["store", "held"] as const) {
        route.route = authority;
        expect(await step("queued")).toEqual({ status: "yielded" });
        expect(await step("current")).toEqual({ status: "yielded" });
        expect(await f.read(BASE)).toBe(BASE_CONTENT);
        expect(git(f.root, ["rev-parse", "HEAD"])).toBe(head);
      }
    },
  );

  it(
    "writes nothing when it cannot record the events, the web is stale, or the policy is off",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      const head = git(f.root, ["rev-parse", "HEAD"]);
      expect(await step("current", { ...f.storage, writableEventSchemaVersion: 3 })).toEqual({
        status: "unavailable",
        code: "event_schema_below_freshness",
      });
      faults.webRebuild = true;
      expect(await step("current")).toEqual({
        status: "unavailable",
        code: "relation_web_stale",
      });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      expect(git(f.root, ["rev-parse", "HEAD"])).toBe(head);

      faults.webRebuild = false;
      const off = await setup((policy) => ({ ...policy, documentFreshness: { enabled: false } }));
      expect(await off.step("current")).toEqual({ status: "disabled" });
      expect(await off.f.read(BASE)).toBe(BASE_CONTENT);
    },
  );
});

describe("the back-link step in the knowledge worker cycle (ADR-0852 section 7)", () => {
  const cycle = (f: FreshnessFixture) =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "back-links",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
    });

  it("writes the missing back links in one cycle", { timeout: 180_000 }, async () => {
    const { f } = await setup();
    expect(await cycle(f)).toMatchObject({
      status: "processed",
      backLinks: { status: "completed", appliedCount: 1, remaining: false },
    });
    expect(await f.read(BASE)).toContain(LINE);
  });

  it(
    "records a failed step and still runs the rest of the cycle",
    { timeout: 180_000 },
    async () => {
      const { f } = await setup();
      faults.step = true;
      expect(await cycle(f)).toMatchObject({
        status: "processed",
        backLinks: { status: "failed", message: "Error: back-link step fault" },
        freshness: { status: "completed" },
      });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
    },
  );
});

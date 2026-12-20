import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";

import { runBackLinkStep } from "../src/back-link-step.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { KNOWLEDGE_STORE_VIEW_DIRECTORY } from "../src/knowledge-store-view-location.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

// The route and the view sync are the store's own contracts, tested with the store; here they
// only decide which branch of the step runs and which storage it writes.
const route = vi.hoisted(() => ({ view: null as ProjectStorage | null }));
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({
    route: route.view === null ? "repository" : "store",
  }),
}));
vi.mock("../src/knowledge-store-view-convergence.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-view-convergence.js")>()),
  syncedKnowledgeStoreView: async () => (route.view === null ? null : { storage: route.view }),
}));

const fixtures: FreshnessFixture[] = [];
beforeEach(() => {
  route.view = null;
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

async function setup() {
  const f = await freshnessFixture();
  fixtures.push(f);
  await f.write(BASE, BASE_CONTENT);
  await f.write(AMEND, AMEND_CONTENT);
  await f.commit("docs: decisions");
  const now = new Date(testNow());
  const step = (state: "current" | "queued" | "running") =>
    runBackLinkStep({ storage: f.storage, now: () => now, convergence: { state } });
  return { f, step };
}

const git = (root: string, args: string[]): string =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

describe("the back-link step (ADR-0852 section 7)", () => {
  it(
    "builds the relation web itself and, under repository authority, writes only while parked",
    { timeout: 120_000 },
    async () => {
      const { f, step } = await setup();
      // A commit moves HEAD, so a queued stage keeps the freshness gate here.
      expect(await step("queued")).toEqual({ status: "yielded" });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      // No freshness observation stored a web: the step rebuilds it and writes the line.
      expect(await step("current")).toEqual({
        status: "completed",
        appliedCount: 1,
        remaining: false,
      });
      expect(await f.read(BASE)).toContain(LINE);
      expect(git(f.root, ["log", "-1", "--format=%s"])).toBe(
        "docs: add reverse header lines to ADR-0001",
      );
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
      route.view = { ...f.storage, paths: resolveProjectPaths(view) };
      const base = git(view, ["rev-parse", "HEAD"]);

      expect(await step("running")).toEqual({ status: "yielded" });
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
});

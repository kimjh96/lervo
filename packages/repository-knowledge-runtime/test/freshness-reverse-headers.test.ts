import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveProjectPaths } from "@lervo/project";
import {
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
  refreshRelationWeb,
} from "@lervo/repository-knowledge";

import { revertFreshnessCandidate } from "../src/freshness-revert.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { applyReverseHeaderEdits } from "../src/freshness-reverse-headers.js";
import { listFreshnessCandidates } from "../src/freshness-state-store.js";
import { KNOWLEDGE_STORE_VIEW_DIRECTORY } from "../src/knowledge-store-view-location.js";
import {
  checkoutFreshnessFixture,
  freshnessFixture,
  type FreshnessFixture,
} from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

const fixtures: FreshnessFixture[] = [];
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
const AMEND_CONTENT = `# ADR-0002: Amend\n\nStatus: \`accepted\`\nAmends: [ADR-0001](0001-base.md), [ADR-0003](../../other/0003-outside.md)\n${BODY}`;
const OUTSIDE = "docs/other/0003-outside.md";

async function setup(repository: () => Promise<FreshnessFixture> = freshnessFixture) {
  const f = await repository();
  fixtures.push(f);
  await f.write(BASE, BASE_CONTENT);
  await f.write(AMEND, AMEND_CONTENT);
  await f.write(OUTSIDE, `# ADR-0003: Outside\n\nStatus: \`accepted\`\n${BODY}`);
  await f.commit("docs: decisions");
  const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(f.root));
  const run = async (now = new Date(testNow())) => {
    expect(await refreshRelationWeb(f.root, { commands: [], now })).toMatchObject({
      status: "current",
    });
    return applyReverseHeaderEdits({ context: { storage: f.storage, now: () => now }, policy });
  };
  return { f, run };
}

describe("reverse header lines through the freshness apply path (ADR-0631)", () => {
  it(
    "inserts the missing line inside the canonical roots, commits it, and settles once",
    { timeout: 120_000 },
    async () => {
      const { f, run } = await setup();
      expect(await run()).toEqual({ appliedCount: 1, remaining: false });
      expect(await f.read(BASE)).toBe(
        `# ADR-0001: Base\n\nStatus: \`accepted\`\nDecision date: 2026-11-01\nAmended by: [ADR-0002](0002-amend.md)\n${BODY}`,
      );
      // The record outside the delegation's canonical roots is never written.
      expect(await f.read(OUTSIDE)).toBe(`# ADR-0003: Outside\n\nStatus: \`accepted\`\n${BODY}`);
      const log = await f.git(["log", "-1", "--format=%s%n%b"]);
      expect(log).toContain("docs: add reverse header lines to ADR-0001");
      expect(log).toContain("Lervo-Freshness-Cross-Check: not_required");
      expect(log).toContain("Lervo-Freshness-Reason: reverse_header");
      expect(await f.git(["status", "--porcelain", "--", "docs"])).toBe("");
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        documentPath: BASE,
        state: "applied",
        tokensObserved: 0,
        mechanical: { kind: "reverse_header" },
      });
      expect(f.eventsOf("document.freshness.candidate.applied")).toHaveLength(1);
      // No provider is asked anything.
      expect(await f.providerCalls()).toEqual([]);
      // The web at the new HEAD finds nothing more to write.
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
    },
  );

  it(
    "waits for uncommitted edits and keeps a reverted line out during its hold",
    { timeout: 120_000 },
    async () => {
      const { f, run } = await setup();
      await f.write(BASE, `${BASE_CONTENT}Draft line.\n`);
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
      await f.write(BASE, BASE_CONTENT);
      expect(await run()).toEqual({ appliedCount: 1, remaining: false });
      const [applied] = await listFreshnessCandidates(f.root);
      await revertFreshnessCandidate({
        storage: f.storage,
        candidate: applied!,
        revertedBy: "owner",
        holdDays: 7,
        now: new Date(testNow()),
      });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      // A later amendment gets its own line; the reverted one stays out.
      await f.write(
        "docs/specs/decisions/0006-later.md",
        `# ADR-0006: Later\n\nStatus: \`accepted\`\nAmends: [ADR-0001](0001-base.md)\n${BODY}`,
      );
      await f.commit("docs: later decision");
      expect(await run()).toEqual({ appliedCount: 1, remaining: false });
      expect(await f.read(BASE)).toContain("Amended by: [ADR-0006](0006-later.md)\n");
      expect(await f.read(BASE)).not.toContain("[ADR-0002]");
      // After the revert hold, the reverted line may be written again, as any reverted edit may.
      const later = new Date(testNow() + 8 * 24 * 3_600_000);
      expect(await run(later)).toEqual({ appliedCount: 1, remaining: false });
      expect(await f.read(BASE)).toContain("Amended by: [ADR-0002](0002-amend.md)\n");
    },
  );

  it("waits for a declaring record's uncommitted edit", { timeout: 120_000 }, async () => {
    const { f, run } = await setup();
    // The web reads working bytes: an uncommitted `Amends` line must not become a committed line.
    await f.write(AMEND, `${AMEND_CONTENT}Draft.\n`);
    expect(await run()).toEqual({ appliedCount: 0, remaining: false });
    expect(await f.read(BASE)).toBe(BASE_CONTENT);
    await f.write(AMEND, AMEND_CONTENT);
    expect(await run()).toEqual({ appliedCount: 1, remaining: false });
  });

  /** The store refuses one event, as a busy one does; every other event is recorded. */
  const refuseOnce = (f: FreshnessFixture, step: "created" | "verified" | "applied") => {
    const append = f.storage.events.append.bind(f.storage.events);
    const spy = vi.spyOn(f.storage.events, "append").mockImplementation((draft) => {
      if (draft.type !== `document.freshness.candidate.${step}`) return append(draft);
      spy.mockRestore();
      throw new Error("the store is busy");
    });
  };
  const states = async (f: FreshnessFixture) =>
    (await listFreshnessCandidates(f.root)).map(({ state }) => state).sort();

  it.each(["created", "verified"] as const)(
    "fails the step whose %s event is refused, and the next step finishes its candidate",
    { timeout: 120_000 },
    async (refused) => {
      const { f, run } = await setup();
      refuseOnce(f, refused);
      await expect(run()).rejects.toThrow("the store is busy");
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      expect(await states(f)).toEqual(["verified"]);
      // A later step has a later time; what the first one recorded is still the same event.
      expect(await run(new Date(testNow() + 60_000))).toEqual({
        appliedCount: 1,
        remaining: false,
      });
      expect(await f.read(BASE)).toContain("Amended by: [ADR-0002](0002-amend.md)\n");
      expect(await states(f)).toEqual(["applied"]);
      for (const step of ["created", "verified", "applied"] as const)
        expect(f.eventsOf(`document.freshness.candidate.${step}`)).toHaveLength(1);
    },
  );

  it(
    "says so when a written line's event is refused, and does not write it twice",
    { timeout: 120_000 },
    async () => {
      const { f, run } = await setup();
      refuseOnce(f, "applied");
      await expect(run()).rejects.toThrow("the store is busy");
      expect(await states(f)).toEqual(["applied"]);
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
    },
  );

  it(
    "proposes the line again when the record changed before its candidate applied",
    { timeout: 120_000 },
    async () => {
      const { f, run } = await setup();
      refuseOnce(f, "created");
      await expect(run()).rejects.toThrow("the store is busy");
      await f.write(BASE, `${BASE_CONTENT}A later sentence.\n`);
      await f.commit("docs: later sentence");
      expect(await run()).toEqual({ appliedCount: 1, remaining: false });
      expect(await f.read(BASE)).toContain("Amended by: [ADR-0002](0002-amend.md)\n");
      expect(await f.read(BASE)).toContain("A later sentence.\n");
      expect(await states(f)).toEqual(["applied", "superseded"]);
    },
  );

  it(
    "leaves the owner's checkout as it is, with no candidate and no commit (ADR-0708)",
    { timeout: 120_000 },
    async () => {
      const { f, run } = await setup(checkoutFreshnessFixture);
      const head = await f.git(["rev-parse", "HEAD"]);
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      expect(await f.git(["rev-parse", "HEAD"])).toBe(head);
      expect(await f.git(["status", "--porcelain", "--", "docs"])).toBe("");
      expect(await listFreshnessCandidates(f.root)).toEqual([]);
    },
  );

  it(
    "writes at most the per-cycle number of records and says more remain",
    { timeout: 120_000 },
    async () => {
      const { f } = await setup();
      const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(f.root));
      for (const number of ["0004", "0005"])
        await f.write(
          `docs/specs/decisions/${number}-more.md`,
          `# ADR-${number}: More\n\nStatus: \`accepted\`\n${BODY}`,
        );
      await f.write(
        AMEND,
        AMEND_CONTENT.replace(
          "Amends: ",
          "Amends: [ADR-0004](0004-more.md), [ADR-0005](0005-more.md), ",
        ),
      );
      await f.commit("docs: more decisions");
      const now = new Date(testNow());
      await refreshRelationWeb(f.root, { commands: [], now });
      expect(
        await applyReverseHeaderEdits({
          context: { storage: f.storage, now: () => now },
          policy,
          maximumDocuments: 2,
        }),
      ).toEqual({ appliedCount: 2, remaining: true });
    },
  );

  it(
    "applies the line in the knowledge store view without a commit, for harvest to carry",
    { timeout: 120_000 },
    async () => {
      const { f } = await setup();
      // ADR-0687: the view is a detached worktree of the checkout's HEAD, registered beside it.
      const checkout = await realpath(f.root);
      const directory = resolve(checkout, KNOWLEDGE_STORE_VIEW_DIRECTORY);
      const view = resolve(directory, "tree");
      await mkdir(directory, { recursive: true });
      execFileSync("git", ["-C", checkout, "worktree", "add", "-q", "--detach", view, "HEAD"]);
      await writeFile(
        resolve(directory, "view.json"),
        `${JSON.stringify({ schemaVersion: 1, checkoutRoot: checkout, viewRoot: view, baseCommit: null, baseDigest: null, baseProposals: {} })}\n`,
      );
      // The view runs under the checkout's delegation, copied byte for byte.
      await mkdir(resolve(view, ".lervo/knowledge"), { recursive: true });
      await copyFile(
        resolve(checkout, CONVERGENCE_DELEGATION_PATH),
        resolve(view, CONVERGENCE_DELEGATION_PATH),
      );
      const head = (): string =>
        execFileSync("git", ["-C", view, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      const base = head();
      const now = new Date(testNow());
      expect(await refreshRelationWeb(view, { commands: [], now })).toMatchObject({
        status: "current",
      });
      const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(view));
      const storage = { ...f.storage, paths: resolveProjectPaths(view) };
      const run = () => applyReverseHeaderEdits({ context: { storage, now: () => now }, policy });
      expect(await run()).toEqual({ appliedCount: 1, remaining: false });
      expect(await readFile(resolve(view, BASE), "utf8")).toContain(
        "Amended by: [ADR-0002](0002-amend.md)\n",
      );
      // No commit in the view and no byte in the checkout: harvest makes it a document proposal.
      expect(head()).toBe(base);
      expect(await f.read(BASE)).toBe(BASE_CONTENT);
      const [candidate] = await listFreshnessCandidates(view);
      expect(candidate).toMatchObject({ documentPath: BASE, state: "applied", commitHash: null });
      // The applied line is settled; the next cycle proposes nothing again.
      expect(await run()).toEqual({ appliedCount: 0, remaining: false });
    },
  );

  it("leaves the lines to the back-link step (ADR-0852)", { timeout: 120_000 }, async () => {
    const { f } = await setup();
    const result = await f.cycle(new Date(testNow()));
    expect(result).toMatchObject({ status: "completed", appliedCount: 0 });
    expect(await f.read(BASE)).toBe(BASE_CONTENT);
    expect(await f.providerCalls()).toEqual([]);
  });
});

// Where the fixes of a freshness view stand (ADR-1181).
import { chmod } from "node:fs/promises";

import { sha256, type DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { appliedFreshnessFixes, freshnessFixPlaces } from "../src/freshness-fix-places.js";
import {
  declineDocumentProposal,
  inspectDocumentProposals,
  settleAppliedDocumentProposal,
} from "../src/knowledge-proposal-lifecycle.js";
import {
  OVERTAKEN_PROPOSAL_REST_MS,
  reviewOvertakenDocumentProposals,
} from "../src/knowledge-proposal-overtaken.js";
import { harvestKnowledgeStoreView } from "../src/knowledge-store-view-harvest.js";
import {
  activateEventWriter,
  isolateKnowledgeStoreState,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import { harvestOnly, moved, now, proposalEnds, sync } from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const TEXT = "# Page\n\nFirst line.\n\nMiddle line.\n\nLast line.\n";
const FIXED = TEXT.replace("First", "Fixed");
const EDITED = TEXT.replace("Last", "Edited");
const CLASHING = TEXT.replace("First", "Owner's");
const linked = (note: string) =>
  TEXT.replace("# Page\n", `# Page\n\nAmended by: [ADR-0002](decisions/0002-b.md) (${note})\n`);
const FIXED_AT = new Date(now().getTime() - 60_000).toISOString();
const SESSION = sha256("session");
const PAGES = ["applied", "held", "carried", "waiting", "overtaken", "declined", "conflict"];
const path = (name: string) => `docs/${name}.md`;

const candidate = (documentPath: string, state = "applied", approvedAt: string | null = FIXED_AT) =>
  ({
    documentPath,
    state,
    approval: approvedAt === null ? null : { approvedAt },
  }) as unknown as DocumentFreshnessCandidateV1;

async function land(root: string, texts: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(texts)) await write(root, path(name), text);
  git(root, "add", "docs");
  git(root, "commit", "--quiet", "-m", "docs: land pages");
  git(root, "push", "--quiet", "origin", "main");
}

/** Changes the page in the view, as a fix does, and stores it as a proposal at that time. */
async function proposeAt(root: string, text: string, at: Date): Promise<void> {
  const location = await sync(root);
  await write(location.viewRoot, path("page"), text);
  await withStore(root, (storage) =>
    harvestKnowledgeStoreView({ location, storage, now: () => at }),
  );
}

describe("the places of the fixes a freshness view applied", () => {
  it("count each fix once, by what became of its proposal", async () => {
    const root = await moved();
    await activateEventWriter(root, 35);
    await land(root, Object.fromEntries(PAGES.map((name) => [name, TEXT])));
    const location = await sync(root);
    for (const name of PAGES) await write(location.viewRoot, path(name), FIXED);
    await harvestOnly(root, location);
    await withStore(root, async (store) => {
      const { proposals } = await inspectDocumentProposals(store, root);
      const of = (name: string) => proposals.find((proposal) => proposal.path === path(name))!;
      await settleAppliedDocumentProposal(store, {
        proposal: of("applied"),
        sessionDigest: SESSION,
        commitSha: "a".repeat(40),
        now: now(),
      });
      await declineDocumentProposal(store, {
        proposal: of("declined"),
        sessionDigest: SESSION,
        reasonCode: "incorrect",
        now: now(),
      });
    });
    await land(root, {
      applied: FIXED,
      held: FIXED.replace("Last", "Edited"),
      carried: EDITED,
      conflict: CLASHING,
    });
    await withStore(root, (store) =>
      reviewOvertakenDocumentProposals(
        store,
        root,
        new Date(Date.now() + 2 * OVERTAKEN_PROPOSAL_REST_MS),
      ),
    );
    await land(root, { overtaken: CLASHING });
    const fixes = [...PAGES, "never-proposed"].map((name) => candidate(path(name)));
    expect(await freshnessFixPlaces(root, fixes)).toEqual({
      status: "read",
      inView: 8,
      onBaseBranch: 2,
      waiting: 2,
      overtaken: 1,
      declined: 1,
      ended: 1,
      unknown: 1,
    });
  });

  it("do not take an end from before the fix for the fix's own", async () => {
    const root = await moved();
    await activateEventWriter(root, 35);
    await land(root, { page: TEXT });
    const location = await sync(root);
    await write(location.viewRoot, path("page"), FIXED);
    await harvestOnly(root, location);
    await withStore(root, async (store) => {
      const { proposals } = await inspectDocumentProposals(store, root);
      await declineDocumentProposal(store, {
        proposal: proposals.find((proposal) => proposal.path === path("page"))!,
        sessionDigest: SESSION,
        reasonCode: "incorrect",
        now: now(),
      });
    });
    const later = new Date(now().getTime() + 60_000).toISOString();
    expect(
      await freshnessFixPlaces(root, [candidate(path("page"), "applied", later)]),
    ).toMatchObject({ inView: 1, declined: 0, unknown: 1 });
  });

  it("give two fixes of one document each its own end", async () => {
    const root = await moved();
    await activateEventWriter(root, 35);
    await land(root, { page: TEXT });
    const minutes = (count: number) => new Date(now().getTime() + count * 60_000);
    const propose = (text: string, at: Date) => proposeAt(root, text, at);
    const held = async (store: Parameters<typeof inspectDocumentProposals>[0]) =>
      (await inspectDocumentProposals(store, root)).proposals.find(
        (proposal) => proposal.path === path("page"),
      )!;
    await propose(FIXED, minutes(0));
    await withStore(root, async (store) =>
      declineDocumentProposal(store, {
        proposal: await held(store),
        sessionDigest: SESSION,
        reasonCode: "incorrect",
        now: minutes(1),
      }),
    );
    await propose(EDITED, minutes(2));
    await withStore(root, async (store) =>
      settleAppliedDocumentProposal(store, {
        proposal: await held(store),
        sessionDigest: SESSION,
        commitSha: "a".repeat(40),
        now: minutes(3),
      }),
    );
    expect(
      await freshnessFixPlaces(root, [
        candidate(path("page")),
        candidate(path("page"), "applied", minutes(2).toISOString()),
      ]),
    ).toMatchObject({ inView: 2, declined: 1, onBaseBranch: 1 });
  });

  // Nari, pli_980dea13: the older proposal stays beside the fix's own until the review ends it.
  it.each([
    { end: "conflicts", older: FIXED, landed: CLASHING },
    { end: "already_held", older: linked("one"), landed: linked("two") },
  ])("do not take an older proposal's end ($end) for the fix's own", async (scene) => {
    const root = await moved();
    await activateEventWriter(root, 35);
    await land(root, { page: TEXT });
    await proposeAt(root, scene.older, now());
    await land(root, { page: scene.landed });
    const later = new Date(now().getTime() + 86_400_000);
    await proposeAt(root, scene.landed.replace("Last", "Fixed"), later);
    const fixes = [candidate(path("page"), "applied", later.toISOString())];
    expect(await freshnessFixPlaces(root, fixes)).toMatchObject({ waiting: 1 });
    const review = await withStore(root, (store) =>
      reviewOvertakenDocumentProposals(
        store,
        root,
        new Date(Date.now() + 2 * OVERTAKEN_PROPOSAL_REST_MS),
      ),
    );
    expect(review).toEqual({ ended: 1, carried: 0, failures: [] });
    expect(await proposalEnds(root)).toMatchObject([{ reasonCode: scene.end }]);
    expect(await freshnessFixPlaces(root, fixes)).toMatchObject({ inView: 1, waiting: 1 });
  });

  it("follow a fix into the proposal that carried it, to that one's end", async () => {
    const root = await moved();
    await activateEventWriter(root, 35);
    await land(root, { page: TEXT });
    await proposeAt(root, FIXED, now());
    await land(root, { page: EDITED });
    const reviewed = new Date(Date.now() + 2 * OVERTAKEN_PROPOSAL_REST_MS);
    await withStore(root, async (store) => {
      expect(await reviewOvertakenDocumentProposals(store, root, reviewed)).toMatchObject({
        carried: 1,
      });
      const { proposals } = await inspectDocumentProposals(store, root);
      await declineDocumentProposal(store, {
        proposal: proposals.find((proposal) => proposal.path === path("page"))!,
        sessionDigest: SESSION,
        reasonCode: "incorrect",
        now: reviewed,
      });
    });
    const fixes = [candidate(path("page"))];
    expect(await freshnessFixPlaces(root, fixes)).toMatchObject({ inView: 1, declined: 1 });
  });

  it("say the store that did not read, never zero", async () => {
    const root = await moved();
    const state = process.env.LERVO_USER_STATE_DIRECTORY!;
    await chmod(state, 0o000);
    try {
      const places = await freshnessFixPlaces(root, [candidate(path("guide"))]);
      expect(places).toEqual({ status: "unread", inView: 1, code: expect.any(String) });
    } finally {
      await chmod(state, 0o700);
    }
  });

  it("start from the fixes applied, whole or in part", () => {
    expect(
      appliedFreshnessFixes([
        candidate("docs/a.md"),
        candidate("docs/b.md", "partially_applied"),
        candidate("docs/c.md", "verified"),
        candidate("docs/d.md", "applied", null),
      ]).map(({ documentPath }) => documentPath),
    ).toEqual(["docs/a.md", "docs/b.md"]);
  });
});

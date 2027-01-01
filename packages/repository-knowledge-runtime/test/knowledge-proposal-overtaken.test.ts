// Document proposals the base branch overtook, and the reason each one ends with (ADR-1181).
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  declineDocumentProposal,
  inspectDocumentProposals,
} from "../src/knowledge-proposal-lifecycle.js";
import {
  MAXIMUM_OVERTAKEN_PER_TURN,
  OVERTAKEN_PROPOSAL_REST_MS,
  overtakenDocumentProposals,
  reviewOvertakenDocumentProposals,
} from "../src/knowledge-proposal-overtaken.js";
import {
  documentProposalEventId,
  readDocumentProposalContent,
} from "../src/knowledge-store-document-proposal.js";
import { knowledgeStoreViewLocation } from "../src/knowledge-store-view-location.js";
import {
  readOvertakenProposalReview,
  reviewAndRecordOvertakenProposals,
} from "../src/knowledge-proposal-review-record.js";
import {
  activateEventWriter,
  isolateKnowledgeStoreState,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import {
  commitGuide,
  GUIDE,
  harvestOnly,
  moved,
  proposals,
  sync,
} from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const PATH = "docs/guide.md";
const FIXED = GUIDE.replace("Old first line.", "New first line.");
const EDITED = GUIDE.replace("Old second line.", "The owner's second line.");
const BOTH = FIXED.replace("Old second line.", "The owner's second line.");
const CLASHING = GUIDE.replace("Old first line.", "The owner's first line.");
const SESSION = sha256("session");
const HOUR = 60 * 60_000;
/** After a commit of this test has rested. */
const rested = () => new Date(Date.now() + OVERTAKEN_PROPOSAL_REST_MS + HOUR);

async function repository(writer: 34 | 35 = 35): Promise<string> {
  const root = await moved();
  await activateEventWriter(root, writer);
  return root;
}

/** Stores `text` for `path` as this checkout's proposal, as a fix in the view does. */
async function propose(root: string, text: string | null, path = PATH): Promise<void> {
  const location = await sync(root);
  if (text === null) await rm(join(location.viewRoot, path));
  else await write(location.viewRoot, path, text);
  expect(await harvestOnly(root, location)).toMatchObject({ status: "stored" });
}

/** Lands `text` on the base branch, as a merged pull request does. */
async function land(root: string, text: string): Promise<void> {
  await commitGuide(root, text);
  git(root, "push", "--quiet", "origin", "main");
}

const review = (root: string, now = rested()) =>
  withStore(root, (store) => reviewOvertakenDocumentProposals(store, root, now));

/** What each proposal event says, oldest first, without the times and the identities. */
const events = (root: string, state = "ended") =>
  withStore(root, async (store) =>
    store.events.listNewestFirst!({ types: ["knowledge.proposal.recorded"], limit: 200 })
      .map((event) => ({
        schemaVersion: event.schemaVersion,
        ...(event.payload as { state: string; reasonCode?: string; contentHash?: string }),
      }))
      .filter((event) => event.state === state)
      .reverse(),
  );
const held = async (root: string) =>
  (await proposals(root)).map(({ path, text, baseHash }) => ({ path, text, baseHash }));
const readable = (root: string, hash: string) =>
  withStore(root, async (store) =>
    new TextDecoder().decode((await readDocumentProposalContent(store, { contentHash: hash }))!),
  );

describe("a document proposal the base branch overtook", () => {
  it("goes on in a proposal for the newer text when both changes hold", async () => {
    const root = await repository();
    await propose(root, FIXED);
    const [before] = await proposals(root);
    await land(root, EDITED);
    expect(await review(root)).toEqual({ ended: 0, carried: 1, failures: [] });
    expect(await held(root)).toEqual([{ path: PATH, text: BOTH, baseHash: sha256(EDITED) }]);
    const [after] = await proposals(root);
    expect(await events(root)).toEqual([
      expect.objectContaining({
        schemaVersion: 35,
        proposalId: documentProposalEventId(before!.itemId),
        reasonCode: "carried",
        nextProposalId: documentProposalEventId(after!.itemId),
        baseHash: sha256(GUIDE),
        contentHash: sha256(FIXED),
      }),
    ]);
    expect((await events(root, "stored")).at(-1)).toMatchObject({
      proposalId: documentProposalEventId(after!.itemId),
    });
    // The carried proposal waits on the base branch's bytes, so an agent is offered it again.
    await withStore(root, async (store) => {
      const { proposals: found } = await inspectDocumentProposals(store, root);
      expect(found.map(({ pending }) => pending)).toEqual([true]);
    });
    expect(await review(root)).toEqual({ ended: 0, carried: 0, failures: [] });
  });

  it("goes on with the proposal that already waits for the newer text", async () => {
    const root = await repository();
    await propose(root, FIXED);
    const third = `${EDITED}\nA third line.\n`;
    await land(root, EDITED);
    await propose(root, third);
    expect(await review(root)).toEqual({ ended: 0, carried: 1, failures: [] });
    expect(await held(root)).toEqual([
      { path: PATH, text: `${BOTH}\nA third line.\n`, baseHash: sha256(EDITED) },
    ]);
  });

  it("ends as already held when the newer text has its change and more", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, BOTH);
    expect(await review(root)).toEqual({ ended: 1, carried: 0, failures: [] });
    expect(await held(root)).toEqual([]);
    expect(await events(root)).toEqual([expect.objectContaining({ reasonCode: "already_held" })]);
  });

  it("ends as already held when the header states its relations in other words", async () => {
    const root = await repository();
    const header = (line: string) => GUIDE.replace("# Guide\n", `# Guide\n\n${line}\n`);
    await propose(root, header("Amended by: [ADR-0002](decisions/0002-b.md) (what it changes)"));
    await land(root, header("Amended by: [ADR-0002](decisions/0002-b.md) (said another way)"));
    expect(await review(root)).toEqual({ ended: 1, carried: 0, failures: [] });
    expect(await events(root)).toEqual([expect.objectContaining({ reasonCode: "already_held" })]);
  });

  it("ends as a conflict, and what it said can still be read", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, CLASHING);
    expect(await review(root)).toEqual({ ended: 1, carried: 0, failures: [] });
    expect(await held(root)).toEqual([]);
    const [end] = await events(root);
    expect(end!.reasonCode).toBe("conflicts");
    expect(await readable(root, end!.contentHash!)).toBe(FIXED);
    // The repository keeps what the owner wrote.
    expect(await readFile(join(root, PATH), "utf8")).toBe(CLASHING);
  });

  it("does not bring back what a session declined for the newer text", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, EDITED);
    await propose(root, BOTH);
    await withStore(root, async (store) => {
      const { proposals: found } = await inspectDocumentProposals(store, root);
      await declineDocumentProposal(store, {
        proposal: found.find(({ pending }) => pending)!,
        sessionDigest: SESSION,
        reasonCode: "incorrect",
        now: new Date(),
      });
    });
    expect(await review(root)).toEqual({ ended: 1, carried: 0, failures: [] });
    expect(await held(root)).toEqual([]);
    expect(await events(root)).toEqual([
      expect.objectContaining({ reasonCode: "declined_before" }),
    ]);
  });

  it("is left alone until the newer text has rested, for the commit that applied it", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, BOTH);
    const soon = new Date(Date.now() + OVERTAKEN_PROPOSAL_REST_MS - HOUR);
    expect(await review(root, soon)).toEqual({ ended: 0, carried: 0, failures: [] });
    expect(await held(root)).toHaveLength(1);
    expect(await events(root)).toEqual([]);
  });

  it("is left to the commit gate when the newer text is exactly the proposal's", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, FIXED);
    expect(await review(root)).toEqual({ ended: 0, carried: 0, failures: [] });
    expect(await held(root)).toHaveLength(1);
  });

  it("stays while a document its text names still waits to be made", async () => {
    const root = await repository();
    const location = await sync(root);
    await writeFile(join(location.viewRoot, PATH), "# Guide\n\n- [First](guide/first.md)\n");
    await write(location.viewRoot, "docs/guide/first.md", "# First\n\nOld first line.\n");
    await harvestOnly(root, location);
    await land(root, EDITED);
    expect(await review(root)).toEqual({ ended: 0, carried: 0, failures: [] });
    expect((await held(root)).map(({ path }) => path)).toContain(PATH);
  });

  it("stays when it deletes a document that somebody edited since", async () => {
    const root = await repository();
    await propose(root, null);
    await land(root, EDITED);
    expect(await review(root)).toEqual({ ended: 0, carried: 0, failures: [] });
    expect(await held(root)).toEqual([{ path: PATH, text: null, baseHash: sha256(GUIDE) }]);
  });

  it("is another checkout's to judge, or nobody's while its document is not committed", async () => {
    const root = await repository();
    await propose(root, FIXED);
    await land(root, EDITED);
    await withStore(root, async (store) => {
      const [proposal] = (await inspectDocumentProposals(store, root)).proposals;
      const chosen = (value: typeof proposal, checkout = root) =>
        overtakenDocumentProposals([value!], checkout).length;
      expect(chosen(proposal)).toBe(1);
      expect(chosen(proposal, `${root}-clone`)).toBe(0);
      expect(chosen({ ...proposal!, uncommitted: true })).toBe(0);
    });
  });

  it("stays below event schema 35, where its reason could not be recorded", async () => {
    const root = await repository(34);
    await propose(root, FIXED);
    await land(root, BOTH);
    expect(await review(root)).toEqual({ ended: 0, carried: 0, failures: [] });
    expect(await held(root)).toHaveLength(1);
  });

  it("is judged with the oldest first, a bounded number in one turn", async () => {
    const root = await repository();
    const paths = Array.from(
      { length: MAXIMUM_OVERTAKEN_PER_TURN + 2 },
      (_, index) => `docs/many/${String(index).padStart(2, "0")}.md`,
    );
    for (const path of paths) await write(root, path, GUIDE);
    git(root, "add", "docs/many");
    git(root, "commit", "--quiet", "-m", "docs: add many");
    git(root, "push", "--quiet", "origin", "main");
    const location = await sync(root);
    for (const path of paths) await write(location.viewRoot, path, FIXED);
    await harvestOnly(root, location);
    for (const path of paths) await write(root, path, CLASHING);
    git(root, "commit", "--quiet", "-am", "docs: edit many");
    git(root, "push", "--quiet", "origin", "main");
    expect(await review(root)).toMatchObject({ ended: MAXIMUM_OVERTAKEN_PER_TURN });
    expect(await review(root)).toMatchObject({ ended: 2 });
    expect(await held(root)).toEqual([]);
  });

  it("stays with the failure named, and keeps no other from its end", async () => {
    const root = await repository();
    await write(root, "docs/other.md", GUIDE);
    git(root, "add", "docs/other.md");
    git(root, "commit", "--quiet", "-m", "docs: add another");
    git(root, "push", "--quiet", "origin", "main");
    await propose(root, FIXED);
    await propose(root, FIXED.replace("New", "Newer"), "docs/other.md");
    await write(root, "docs/other.md", CLASHING);
    await land(root, CLASHING);
    const lost = sha256(FIXED).slice("sha256:".length);
    const location = knowledgeStoreViewLocation(root);
    const record = await withStore(root, (store) => {
      const artifacts = new Proxy(store.artifacts, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (typeof value !== "function") return value;
          return (...input: unknown[]) => {
            if (String(input[0]).includes(lost))
              throw Object.assign(new Error("unreadable"), { code: "EACCES" });
            return (value as (...values: unknown[]) => unknown).apply(target, input);
          };
        },
      });
      return reviewAndRecordOvertakenProposals(
        location,
        { ...store, artifacts } as KnowledgeStoreStorage,
        rested(),
      );
    });
    expect(record).toMatchObject({ ended: 1, carried: 0, failed: 1 });
    expect(record.failureCode).toEqual(expect.any(String));
    expect((await held(root)).map(({ path }) => path)).toEqual([PATH]);
    expect(await readOvertakenProposalReview(location)).toEqual({ status: "read", review: record });
  });
});

describe("the record of the last review of overtaken proposals", () => {
  it("tells a review that never ran from a record that cannot be read", async () => {
    const root = await repository();
    const location = knowledgeStoreViewLocation(root);
    expect(await readOvertakenProposalReview(location)).toEqual({ status: "none" });
    await withStore(root, (store) =>
      reviewAndRecordOvertakenProposals(location, store, new Date("2026-12-31T00:00:00.000Z")),
    );
    expect(await readOvertakenProposalReview(location)).toEqual({
      status: "read",
      review: {
        schemaVersion: 1,
        at: "2026-12-31T00:00:00.000Z",
        ended: 0,
        carried: 0,
        failed: 0,
        failureCode: null,
      },
    });
    await writeFile(
      join(location.registrationPath, "..", "proposal-review.json"),
      '{"schemaVersion":1}',
    );
    expect(await readOvertakenProposalReview(location)).toEqual({
      status: "unreadable",
      code: "knowledge_proposal_review_unreadable",
    });
  });
});

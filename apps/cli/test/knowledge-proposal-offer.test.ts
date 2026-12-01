import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { KNOWLEDGE_FROZEN_LIST_END, sha256 } from "@lervo/repository-knowledge";
import {
  applyKnowledgeProposal,
  applyKnowledgeStoreMigration,
  declineKnowledgeProposal,
  listKnowledgeProposals,
  MAXIMUM_PROPOSALS_PER_DOCUMENT,
  offerKnowledgeProposals,
  pendingKnowledgeProposalsAt,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  settleKnowledgeProposals,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  readDocumentProposals,
  type DocumentProposal,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { runKnowledgeProposals } from "../src/knowledge-proposal-command.js";
import {
  stopReasonWithProposalOffer,
  terminalProposalOffer,
  withProposalOffer,
} from "../src/terminal-proposal-offer.js";
import { FakeForge, git, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-proposal-offer-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const GUIDE = "# Guide\n\nFirst line.\n\nSecond line.\n\nThird line.\n";
const PROPOSED = "# Guide\n\nFirst line, made current.\n\nSecond line.\n\nThird line.\n";
const NOW = new Date("2026-12-02T09:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const SESSION = sha256("session-one");
const OTHER_SESSION = sha256("session-two");

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** A repository whose knowledge moved to the store, with its cleanup merged. */
async function moved(): Promise<string> {
  const root = await storeRepository(roots, { "docs/guide.md": GUIDE });
  const forge = new FakeForge();
  await withStore(root, async (storage) => {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge,
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  });
  return root;
}

/** Stores a proposal as harvest would: one item per document and base, at `at`. */
async function storeProposal(
  root: string,
  input: { base?: string | null; text: string; at?: Date; path?: string },
): Promise<string> {
  const path = input.path ?? "docs/guide.md";
  const base = input.base === undefined ? GUIDE : input.base;
  return withStore(root, async (store) => {
    const theirs = new TextEncoder().encode(input.text);
    await store.artifacts.put(theirs);
    if (base !== null) await store.artifacts.put(new TextEncoder().encode(base));
    const baseHash = base === null ? null : sha256(base);
    const itemId = documentProposalItemId(path, baseHash);
    const proposal: DocumentProposal = {
      schemaVersion: 1,
      path,
      baseHash,
      contentHash: sha256(theirs),
      checkoutDigest: sha256(root),
      kinds: ["freshness"],
      frozenListRemovals: [],
    };
    const encoded = encodeDocumentProposal(proposal);
    await writeKnowledge(store, {
      request: {
        requestId: `kwr_${sha256(`${path}${base}${input.text}`).slice(7, 31)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(store).version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "document_proposal", contentHash: sha256(encoded) }],
      },
      contents: new Map([[sha256(encoded), encoded]]),
      writer: "local",
      now: input.at ?? NOW,
    });
    return documentProposalEventId(itemId);
  });
}

async function outcomes(root: string) {
  return withStore(root, async (store) =>
    store.events
      .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
      .map((event) => event.payload as Record<string, unknown>)
      .filter((payload) => payload.state !== "stored"),
  );
}

const stored = (root: string) =>
  withStore(root, async (store) => readDocumentProposals(store, readKnowledgeStore(store)));
const offer = (root: string, sessionDigest = SESSION, now = NOW) =>
  withStore(root, async (storage) => {
    const result = await offerKnowledgeProposals({ storage, root, sessionDigest, now });
    await result.record();
    return result;
  });
const settle = (root: string, now = NOW) =>
  withStore(root, (storage) => settleKnowledgeProposals({ storage, root, now }));

/** The agent's own change to the guide's last line, which a proposal's first-line edit merges with. */
async function editLastLine(root: string): Promise<void> {
  await writeFile(join(root, "docs/guide.md"), GUIDE.replace("Third line.", "Third line, edited."));
}

describe("offering stored document proposals", () => {
  it("offers a pending proposal for a changed document once per session and records offered", async () => {
    const root = await moved();
    const proposalId = await storeProposal(root, { text: PROPOSED });
    // An unchanged checkout touches no document, so nothing is offered.
    expect((await offer(root)).text).toBeNull();
    await editLastLine(root);
    const first = await offer(root);
    expect(first.offers).toEqual([
      {
        proposalId,
        path: "docs/guide.md",
        kinds: ["freshness"],
        merge: "clean",
        frozenListRemovals: [],
      },
    ]);
    expect(first.text).toContain(`lervo knowledge proposals apply <id>`);
    expect(first.text).toContain(proposalId);
    expect((await offer(root)).text).toBeNull();
    expect((await offer(root, OTHER_SESSION)).offers).toHaveLength(1);
    expect(await outcomes(root)).toEqual([
      expect.objectContaining({ proposalId, state: "offered", sessionDigest: SESSION }),
      expect.objectContaining({ proposalId, state: "offered", sessionDigest: OTHER_SESSION }),
    ]);
    // An offer the hook never held records nothing.
    await withStore(root, (storage) =>
      offerKnowledgeProposals({ storage, root, sessionDigest: sha256("unheld"), now: NOW }),
    );
    expect(await outcomes(root)).toHaveLength(2);
  });

  it("recomputes the frozen-list line at offer time; a line already deleted counts as removed", async () => {
    const root = await moved();
    const ignore = await readFile(join(root, ".prettierignore"), "utf8");
    await writeFile(
      join(root, ".prettierignore"),
      ignore.replace(KNOWLEDGE_FROZEN_LIST_END, `/docs/guide.md\n${KNOWLEDGE_FROZEN_LIST_END}`),
    );
    git(root, "commit", "--quiet", "-am", "chore: freeze the guide");
    // Stored before the list named the guide, so the proposal itself names no removal.
    await storeProposal(root, { text: PROPOSED });
    await editLastLine(root);
    expect((await offer(root)).offers[0]!.frozenListRemovals).toEqual(["docs/guide.md"]);
    await writeFile(join(root, ".prettierignore"), ignore);
    expect((await offer(root, OTHER_SESSION)).offers[0]!.frozenListRemovals).toEqual([]);
  });

  it("applies a proposal merged with the change, and the commit that holds it settles applied", async () => {
    const root = await moved();
    const ignore = await readFile(join(root, ".prettierignore"), "utf8");
    await writeFile(
      join(root, ".prettierignore"),
      ignore.replace(KNOWLEDGE_FROZEN_LIST_END, `/docs/guide.md\n${KNOWLEDGE_FROZEN_LIST_END}`),
    );
    git(root, "commit", "--quiet", "-am", "chore: freeze the guide");
    const proposalId = await storeProposal(root, { text: PROPOSED });
    await editLastLine(root);
    await offer(root);
    const applied = await withStore(root, (storage) =>
      applyKnowledgeProposal({ storage, root, proposalId, sessionDigest: null, now: NOW }),
    );
    expect(applied).toEqual({
      status: "applied",
      path: "docs/guide.md",
      frozenListRemovals: ["docs/guide.md"],
    });
    const merged = PROPOSED.replace("Third line.", "Third line, edited.");
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(merged);
    expect(await readFile(join(root, ".prettierignore"), "utf8")).not.toContain("/docs/guide.md");
    // Applied in the working tree only: nothing settles until a commit holds the bytes.
    expect(await settle(root)).toEqual({ applied: 0, aged: 0, pruned: 0 });
    git(root, "commit", "--quiet", "-am", "docs: apply the stored proposal");
    const commitSha = git(root, "rev-parse", "HEAD").trim();
    expect(await settle(root)).toEqual({ applied: 1, aged: 0, pruned: 0 });
    expect(await stored(root)).toEqual([]);
    expect(await outcomes(root)).toContainEqual(
      expect.objectContaining({ proposalId, state: "applied", commitSha, sessionDigest: SESSION }),
    );
  });

  it("removes a proposal a commit applied by hand and records applied with that commit", async () => {
    const root = await moved();
    const proposalId = await storeProposal(root, { text: PROPOSED });
    await writeFile(join(root, "docs/guide.md"), PROPOSED);
    git(root, "commit", "--quiet", "-am", "docs: make the first line current");
    const commitSha = git(root, "rev-parse", "HEAD").trim();
    expect(await settle(root)).toMatchObject({ applied: 1 });
    expect(await stored(root)).toEqual([]);
    const applied = (await outcomes(root)).find((event) => event.state === "applied");
    expect(applied).toMatchObject({ proposalId, commitSha, kind: "freshness" });
    expect(applied).not.toHaveProperty("sessionDigest");
  });

  it("refuses a conflicting apply and writes nothing", async () => {
    const root = await moved();
    const proposalId = await storeProposal(root, { text: PROPOSED });
    const ours = GUIDE.replace("First line.", "First line, rewritten by the agent.");
    await writeFile(join(root, "docs/guide.md"), ours);
    expect((await offer(root)).offers[0]!.merge).toBe("conflict");
    const result = await withStore(root, (storage) =>
      applyKnowledgeProposal({ storage, root, proposalId, sessionDigest: SESSION, now: NOW }),
    );
    expect(result).toEqual({ status: "conflict", path: "docs/guide.md" });
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(ours);
  });

  it("keeps a proposal declined as out of scope and removes one declined as incorrect", async () => {
    const root = await moved();
    const proposalId = await storeProposal(root, { text: PROPOSED });
    await editLastLine(root);
    await offer(root);
    const decline = (reasonCode: "out_of_scope" | "incorrect") =>
      withStore(root, (storage) =>
        declineKnowledgeProposal({
          storage,
          root,
          proposalId,
          reasonCode,
          sessionDigest: null,
          now: NOW,
        }),
      );
    expect(await decline("out_of_scope")).toEqual({ path: "docs/guide.md", removed: false });
    expect(await stored(root)).toHaveLength(1);
    // The same session is not offered it again; the next pull request's session is.
    expect((await offer(root)).text).toBeNull();
    expect((await offer(root, OTHER_SESSION)).offers).toHaveLength(1);
    expect(await decline("incorrect")).toEqual({ path: "docs/guide.md", removed: true });
    expect(await stored(root)).toEqual([]);
    const declined = (await outcomes(root)).filter((event) => event.state === "declined");
    expect(declined).toEqual([
      expect.objectContaining({ reasonCode: "out_of_scope", sessionDigest: SESSION }),
      expect.objectContaining({ reasonCode: "incorrect", sessionDigest: OTHER_SESSION }),
    ]);
  });

  it("ages a proposal from the first version of its current lifetime, once per lifetime", async () => {
    const root = await moved();
    const first = new Date(NOW.getTime() - 8 * DAY);
    const proposalId = await storeProposal(root, { text: PROPOSED, at: first });
    // A later change accumulates in the same item and does not restart the wait.
    await storeProposal(root, { text: `${PROPOSED}\nMore.\n`, at: new Date(NOW.getTime() - DAY) });
    expect(await pendingKnowledgeProposalsAt(root, NOW)).toMatchObject({
      count: 1,
      aged: 1,
      oldestSince: first.toISOString(),
    });
    expect(await settle(root)).toMatchObject({ aged: 1 });
    expect(await settle(root)).toMatchObject({ aged: 1 });
    expect((await outcomes(root)).filter((event) => event.state === "aged")).toEqual([
      expect.objectContaining({ proposalId, kind: "freshness" }),
    ]);
    // Removed and stored again: a new lifetime, which has not waited seven days.
    await withStore(root, (storage) =>
      declineKnowledgeProposal({
        storage,
        root,
        proposalId,
        reasonCode: "superseded",
        sessionDigest: SESSION,
        now: NOW,
      }),
    );
    await storeProposal(root, { text: `${PROPOSED}\nAgain.\n`, at: NOW });
    expect(await pendingKnowledgeProposalsAt(root, NOW)).toMatchObject({ count: 1, aged: 0 });
    expect(await settle(root)).toMatchObject({ aged: 0 });
  });

  it("caps proposals per document across bases and never prunes one pending here", async () => {
    const root = await moved();
    const pending = await storeProposal(root, {
      text: PROPOSED,
      at: new Date(NOW.getTime() - 30 * DAY),
    });
    const others: string[] = [];
    for (let index = 0; index < 6; index += 1)
      others.push(
        await storeProposal(root, {
          base: `# Guide\n\nAnother base ${index}.\n`,
          text: `# Guide\n\nAnother proposal ${index}.\n`,
          at: new Date(NOW.getTime() - (20 - index) * DAY),
        }),
      );
    const settled = await settle(root);
    expect(settled.pruned).toBe(7 - MAXIMUM_PROPOSALS_PER_DOCUMENT);
    const left = (await stored(root)).map((proposal) => documentProposalEventId(proposal.itemId));
    expect(left).toHaveLength(MAXIMUM_PROPOSALS_PER_DOCUMENT);
    expect(left).toContain(pending);
    // The oldest other bases went first; the newest stay.
    expect(left).toEqual(expect.arrayContaining(others.slice(-3)));
    expect(await settle(root)).toMatchObject({ pruned: 0 });
  });

  it("offers through the commit hook once per session and joins the offer to delivered rules", async () => {
    const root = await moved();
    await storeProposal(root, { text: PROPOSED });
    await editLastLine(root);
    const hookOffer = () =>
      terminalProposalOffer({
        evidenceRoot: root,
        executionRoot: root,
        providerSessionId: "session-one",
        now: NOW,
        deadline: performance.now() + 30_000,
      });
    const text = await hookOffer();
    expect(text).toContain("docs/guide.md");
    expect(await hookOffer()).toBeNull();
    expect(withProposalOffer({ decision: "none", text: "" }, text)).toEqual({
      decision: "context",
      text,
    });
    expect(withProposalOffer({ decision: "deny", text: "Rules." }, text)).toEqual({
      decision: "deny",
      text: `Rules.\n\n${text}`,
    });
    // A deadline already past offers nothing and records nothing.
    expect(
      await terminalProposalOffer({
        evidenceRoot: root,
        executionRoot: root,
        providerSessionId: "session-three",
        now: NOW,
        deadline: performance.now() - 1,
      }),
    ).toBeNull();
    expect(await outcomes(root)).toHaveLength(1);
  });

  it("blocks the first Stop once with the offer, after a conversation's own reason", async () => {
    const root = await moved();
    await storeProposal(root, { text: PROPOSED });
    await editLastLine(root);
    const stop = (reason: string | null, providerSessionId: string) =>
      stopReasonWithProposalOffer(reason, { workingDirectory: root, providerSessionId, now: NOW });
    const reason = await stop("Resolve the claim conflict.", "session-one");
    expect(reason).toMatch(/^Resolve the claim conflict\.\n\nLervo stores 1 proposal /u);
    // The same session's next Stop has nothing new to offer, so only its own reason blocks.
    expect(await stop(null, "session-one")).toBeNull();
    expect(await stop(null, "session-two")).toContain("docs/guide.md");
  });

  it("lists, applies, and declines through `lervo knowledge proposals`", async () => {
    const root = await moved();
    const proposalId = await storeProposal(root, { text: PROPOSED });
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const code = await runKnowledgeProposals(
        args,
        { cwd: root, stdin: async () => "", stdout: (line) => out.push(line), stderr: () => {} },
        { CLAUDE_CODE_SESSION_ID: "session-one" },
        () => NOW,
      );
      return { code, out: out.join("") };
    };
    const listed = await run("--json");
    expect(JSON.parse(listed.out)).toMatchObject({
      proposals: [{ proposalId, path: "docs/guide.md", merge: "clean" }],
    });
    expect(await withStore(root, (storage) => listKnowledgeProposals({ storage, root }))).toEqual(
      JSON.parse(listed.out).proposals,
    );
    expect((await run("decline", proposalId)).code).toBe(1);
    expect((await run("apply", proposalId)).code).toBe(0);
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(PROPOSED);
    expect((await run("decline", proposalId, "--reason", "out_of_scope")).code).toBe(0);
    expect((await outcomes(root)).at(-1)).toMatchObject({
      state: "declined",
      reasonCode: "out_of_scope",
      sessionDigest: SESSION,
    });
  });
});

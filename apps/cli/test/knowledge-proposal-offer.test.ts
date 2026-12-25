// Offering stored document proposals at the commit gate and a prompt, and recording what follows
// (ADR-0687, delivery.md "Proposals for repository documents"): offered once per session, applied
// with its commit, declined with a reason, aged after 7 days, and never passed when unchecked.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeFrozenListEntries,
  sha256,
  withPolicyKnowledgeAuthority,
  withKnowledgeFrozenList,
} from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  inspectDocumentProposals,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  settleAppliedDocumentProposal,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import * as prettier from "prettier";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
  type DocumentProposal,
  type StoredDocumentProposal,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { recordAgedDocumentProposals } from "../../../packages/repository-knowledge-runtime/src/knowledge-proposal-lifecycle.js";
import { planHarvestGroup } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest-plan.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import {
  knowledgeProposalAttentionItems,
  readKnowledgeProposalAttention,
} from "../src/knowledge-proposal-attention.js";
import { declineProposal, runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import {
  offerDocumentProposals,
  defaultProposalOfferPorts,
} from "../src/knowledge-proposal-offer.js";
import { attentionLervoDebt } from "../src/repository-health-lervo-debt.js";
import { runCli } from "../src/main.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { proposalContextAtPrompt } from "../src/terminal-proposal-gate.js";
import type { CliIo } from "../src/types.js";
// The store-mode format check CI runs (scripts/quality/run-prettier.mjs), an untyped script.
const formatOwnership = "../../../scripts/quality/lib/format-ownership.mjs";
const { frozenFormatListProblems } = (await import(formatOwnership)) as {
  frozenFormatListProblems(
    root: string,
    changedPaths: () => Promise<string[]>,
    baseFrozenPaths: () => Promise<string[] | null>,
  ): Promise<string[]>;
};
import { FakeForge, git, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let state = "";
beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-proposal-offer-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const GUIDE = "# Guide\n\nFirst line.\n\nSecond line.\n";
const PROPOSED = "# Guide\n\nFirst line, normalized.\n\nSecond line.\n";
const STAGED = "# Guide\n\nFirst line.\n\nSecond line, edited by the agent.\n";
const SESSION = "session-proposal";
const AGENT = `agt_${"d".repeat(24)}`;
const at = new Date("2026-12-02T09:00:00.000Z");

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/**
 * A checkout at store authority with one pending normalization proposal for each of `paths`, each
 * a document holding GUIDE; `proposalId` names the first.
 */
async function checkoutWithProposal(
  proposed = PROPOSED,
  paths: readonly string[] = ["docs/guide.md"],
): Promise<{ root: string; proposalId: string; proposalIds: string[] }> {
  const root = await storeRepository(roots, Object.fromEntries(paths.map((path) => [path, GUIDE])));
  const forge = new FakeForge();
  const proposalIds = await withStore(root, async (storage) => {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge,
      restoreReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    const base = Buffer.from(GUIDE);
    const proposedBytes = Buffer.from(proposed);
    await storage.artifacts.put(base);
    await storage.artifacts.put(proposedBytes);
    const proposals = paths.map((path) => {
      const bytes = encodeDocumentProposal({
        schemaVersion: 1,
        path,
        baseHash: sha256(base),
        contentHash: sha256(proposedBytes),
        checkoutDigest: sha256(root),
        kinds: ["normalization"],
      });
      return { itemId: documentProposalItemId(path, sha256(base)), bytes };
    });
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"7".repeat(24)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: proposals.map(({ itemId, bytes }) => ({
          itemId,
          kind: "document_proposal" as const,
          contentHash: sha256(bytes),
        })),
      },
      contents: new Map(proposals.map(({ bytes }) => [sha256(bytes), bytes])),
      writer: "local",
      now: at,
    });
    return proposals.map(({ itemId }) => documentProposalEventId(itemId));
  });
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: SESSION,
    provider: "claude",
    projectId: "prj_store_fixture",
    branch: "main",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: at.toISOString(),
    agentId: AGENT,
  });
  return { root, proposalId: proposalIds[0]!, proposalIds };
}

async function proposalEvents(root: string) {
  return withStore(root, async (storage) =>
    storage.events
      .list({ types: ["knowledge.proposal.recorded"], limit: 100 })
      .map((event) => event.payload as Record<string, unknown>)
      .filter((payload) => payload.state !== "stored"),
  );
}

async function offer(root: string, now = at, ports = defaultProposalOfferPorts()) {
  const answer = await offerDocumentProposals({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: SESSION,
    now,
    ports,
  });
  if (answer.status === "offered") await answer.shown();
  return answer;
}

function io(root: string) {
  const out: string[] = [];
  const err: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => "",
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  };
  return { value, out, err };
}

const sessionDigest = providerSessionDigest("claude", SESSION);

/** The branch's commits land on the base branch, as a merged pull request's do. */
function land(root: string): string {
  git(root, "push", "--quiet", "origin", "HEAD:main");
  return git(root, "rev-parse", "HEAD").trim();
}

/** Stores `proposed` as the proposal for docs/guide.md over GUIDE, as harvest does; its item hash. */
async function storeProposalContent(
  storage: KnowledgeStoreStorage,
  itemId: string,
  root: string,
  proposed: string,
): Promise<string> {
  const proposedBytes = Buffer.from(proposed);
  await storage.artifacts.put(proposedBytes);
  const bytes = encodeDocumentProposal({
    schemaVersion: 1,
    path: "docs/guide.md",
    baseHash: sha256(Buffer.from(GUIDE)),
    contentHash: sha256(proposedBytes),
    checkoutDigest: sha256(root),
    kinds: ["normalization"],
  });
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${sha256(bytes).slice(7, 31)}`,
      origin: "lervo",
      baseVersion: readKnowledgeStore(storage).version,
      afterRequestIds: [],
      changes: [{ itemId, kind: "document_proposal", contentHash: sha256(bytes) }],
    },
    contents: new Map([[sha256(bytes), bytes]]),
    writer: "local",
    now: at,
  });
  return sha256(bytes);
}

/**
 * `storage`, with `competitor` run once just before its next write takes the store's lock, as
 * another process's write that lands between a read and the lock.
 */
function racedBy(storage: KnowledgeStoreStorage, competitor: () => void): KnowledgeStoreStorage {
  let pending = true;
  const bound = <T extends object>(target: T, key: string | symbol) => {
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  };
  const events = new Proxy(storage.events, {
    get(target, key) {
      if (key !== "transact" || !pending) return bound(target, key);
      return (...args: Parameters<typeof target.transact>) => {
        pending = false;
        competitor();
        return target.transact(...args);
      };
    },
  });
  return new Proxy(storage, {
    get: (target, key) => (key === "events" ? events : bound(target, key)),
  });
}

function documentProposals(root: string) {
  return withStore(root, async (storage) =>
    [...readKnowledgeStore(storage).items.values()].filter(
      (item) => item.kind === "document_proposal",
    ),
  );
}

describe("the proposal gate", () => {
  it("offers a pending proposal once to a session whose staged change includes its document", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    // Nothing staged touches the document: nothing is offered.
    expect(await offer(root)).toEqual({ status: "none" });
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const first = await offer(root);
    expect(first).toMatchObject({ status: "offered", proposalIds: [proposalId] });
    expect(first.status === "offered" && first.text).toContain("docs/guide.md (normalization");
    expect(first.status === "offered" && first.text).toContain("applies cleanly");
    // The same session is not offered the same proposal again.
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({
        proposalId,
        state: "offered",
        sessionDigest,
        kind: "normalization",
      }),
    ]);
  });

  it("applies the merge as the agent's own commit and records it applied with that commit", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(
      join(root, ".prettierignore"),
      withKnowledgeFrozenList("node_modules/\n", ["docs/guide.md", "docs/other.md"]),
    );
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "commit", "--quiet", "-am", "docs: the agent's own change");
    const applied = io(root);
    expect(await runKnowledgeProposal(["apply", proposalId], applied.value)).toBe(0);
    // The merge holds the agent's change and the proposal; its frozen-list line now names its hash.
    const merged = "# Guide\n\nFirst line, normalized.\n\nSecond line, edited by the agent.\n";
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(merged);
    expect(
      knowledgeFrozenListEntries(await readFile(join(root, ".prettierignore"), "utf8")),
    ).toEqual([
      { path: "docs/guide.md", contentHash: sha256(merged) },
      { path: "docs/other.md", contentHash: null },
    ]);
    git(root, "commit", "--quiet", "-am", "docs: apply the stored proposal");
    // Only on the pull request's branch, it is not applied yet: an abandoned one keeps it stored.
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([]);
    expect(await documentProposals(root)).toHaveLength(1);
    const commit = land(root);
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied", sessionDigest, commitSha: commit }),
    ]);
    // Applied on the base branch, the proposal left the store.
    expect(await documentProposals(root)).toEqual([]);
  });

  it("records a proposal a commit applied by hand once the committed bytes equal it", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), PROPOSED);
    git(root, "commit", "--quiet", "-am", "docs: normalize by hand");
    await offer(root);
    expect(await proposalEvents(root)).toEqual([]);
    const commit = land(root);
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied", commitSha: commit }),
    ]);
  });

  it("judges nothing landed on a checkout whose origin names no default branch", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), PROPOSED);
    git(root, "commit", "--quiet", "-am", "docs: normalize by hand");
    // Without origin/HEAD the base is still origin/main, so the unpushed commit settles nothing.
    git(root, "remote", "set-head", "origin", "--delete");
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([]);
    // With no origin branch to read either, HEAD is never taken for the base (pli_60389301).
    git(root, "update-ref", "-d", "refs/remotes/origin/main");
    // Attention shows it before any commit gate or Stop runs (pli_b48b4f9e).
    const quiet = await readKnowledgeProposalAttention(root, root, at);
    expect(quiet.unchecked).toMatchObject({ reason: "proposal_base_ref_unresolved", count: 1 });
    expect(knowledgeProposalAttentionItems(quiet)).toEqual([
      expect.objectContaining({
        kind: "knowledge_proposal_unchecked",
        reasonCode: "proposal_base_ref_unresolved",
        instruction: expect.stringContaining("origin names no default branch"),
      }),
    ]);
    const unresolved = await offer(root);
    expect(unresolved).toMatchObject({
      status: "unchecked",
      reason: "proposal_base_ref_unresolved",
    });
    expect(await proposalEvents(root)).toEqual([]);
    expect(await documentProposals(root)).toHaveLength(1);
    expect((await readKnowledgeProposalAttention(root, root, at)).unchecked).toMatchObject({
      reason: "proposal_base_ref_unresolved",
    });
    const listed = io(root);
    expect(await runKnowledgeProposal(["list"], listed.value)).toBe(1);
    expect(listed.err.join("")).toContain("proposal_base_ref_unresolved: origin names no default");
    await expect(
      withStore(root, (storage) =>
        recordAgedDocumentProposals(storage, root, new Date(at.getTime() + 8 * 86_400_000)),
      ),
    ).rejects.toMatchObject({ code: "proposal_base_ref_unresolved" });
    // Once origin's branch is read again, the check finishes and the landed commit settles it.
    git(root, "fetch", "--quiet", "origin");
    expect(await offer(root)).toEqual({ status: "none" });
    expect((await readKnowledgeProposalAttention(root, root, at)).unchecked).toBeNull();
    const commit = land(root);
    await offer(root);
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied", commitSha: commit }),
    ]);
  });

  it("records a decline with its reason from the declining agent's session", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const refused = io(root);
    expect(
      await runKnowledgeProposal(
        ["decline", proposalId, "--reason", "incorrect"],
        refused.value,
        {},
      ),
    ).toBe(1);
    expect(refused.err.join("")).toContain("knowledge_proposal_session_required");
    const declined = io(root);
    expect(
      await runKnowledgeProposal(["decline", proposalId, "--reason", "incorrect"], declined.value, {
        ...process.env,
        CLAUDE_CODE_SESSION_ID: SESSION,
        LERVO_AGENT_ID: AGENT,
      }),
    ).toBe(0);
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({
        proposalId,
        state: "declined",
        sessionDigest,
        reasonCode: "incorrect",
      }),
    ]);
    const listed = io(root);
    expect(await runKnowledgeProposal(["list"], listed.value)).toBe(0);
    expect(listed.out.join("")).toBe("No stored document proposals.\n");
  });

  it("declines a proposal stored again with the same content, and harvest stores it no more", async () => {
    // kpr_e388793d: declined at 09:27Z on 2026-12-06, stored again with the same content at
    // 09:37Z, and a second decline printed Declined while the store kept it (pli_e5069900).
    const { root, proposalId } = await checkoutWithProposal();
    const agentSession = {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: SESSION,
      LERVO_AGENT_ID: AGENT,
    };
    const decline = async () => {
      const declined = io(root);
      const code = await runKnowledgeProposal(
        ["decline", proposalId, "--reason", "superseded"],
        declined.value,
        agentSession,
      );
      return { code, out: declined.out.join(""), err: declined.err.join("") };
    };
    expect((await decline()).code).toBe(0);
    const item = documentProposalItemId("docs/guide.md", sha256(Buffer.from(GUIDE)));
    const harvest = (storage: KnowledgeStoreStorage, existing: StoredDocumentProposal) =>
      planHarvestGroup({
        group: ["docs/guide.md"],
        changed: new Map([["docs/guide.md", Buffer.from(PROPOSED)]]),
        committed: new Map([["docs/guide.md", Buffer.from(GUIDE)]]),
        ownership: new Map(),
        aliases: new Map(),
        existing: new Map([[item, existing]]),
        baseProposals: new Map(),
        superseded: () => [],
        stored: () => false,
        freshnessApplied: new Map(),
        storage,
        checkout: sha256(root),
      });
    const proposed = await withStore(root, async (storage) => {
      // A writer that does not ask stores the same content again, as harvest did before.
      const proposal: DocumentProposal = {
        schemaVersion: 1,
        path: "docs/guide.md",
        baseHash: sha256(Buffer.from(GUIDE)),
        contentHash: sha256(Buffer.from(PROPOSED)),
        checkoutDigest: sha256(root),
        kinds: ["normalization"],
      };
      const bytes = encodeDocumentProposal(proposal);
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"8".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [{ itemId: item, kind: "document_proposal", contentHash: sha256(bytes) }],
        },
        contents: new Map([[sha256(bytes), bytes]]),
        writer: "local",
        now: at,
      });
      const planned = await harvest(storage, {
        ...proposal,
        itemId: item,
        itemContentHash: sha256(bytes),
      });
      return "plan" in planned ? planned.plan : null;
    });
    // The declined bytes for this base are not proposed again, and the stored copy is removed.
    expect(proposed).toMatchObject({ proposals: 0 });
    expect(proposed?.changes).toEqual([
      { itemId: item, kind: "document_proposal", contentHash: null },
    ]);
    const again = await decline();
    expect(again).toMatchObject({ code: 0, err: "" });
    expect(again.out).toContain(`Declined ${proposalId}`);
    expect((await proposalEvents(root)).map((event) => event.state)).toEqual([
      "declined",
      "declined",
    ]);
    const listed = io(root);
    expect(await runKnowledgeProposal(["list"], listed.value)).toBe(0);
    expect(listed.out.join("")).toBe("No stored document proposals.\n");
    // A decline of what is no longer stored says so, and is not reported as done.
    const gone = await decline();
    expect(gone.code).toBe(1);
    expect(gone.err).toContain("knowledge_proposal_unknown");
    // Other bytes for the same base are a new proposal, and harvest stores them.
    const other = await withStore(root, async (storage) => {
      const planned = await planHarvestGroup({
        group: ["docs/guide.md"],
        changed: new Map([["docs/guide.md", Buffer.from(STAGED)]]),
        committed: new Map([["docs/guide.md", Buffer.from(GUIDE)]]),
        ownership: new Map(),
        aliases: new Map(),
        existing: new Map(),
        baseProposals: new Map(),
        superseded: () => [],
        stored: () => false,
        freshnessApplied: new Map(),
        storage,
        checkout: sha256(root),
      });
      return "plan" in planned ? planned.plan.proposals : null;
    });
    expect(other).toBe(1);
  });

  it("declines nothing when another writer replaced or settled the proposal after it was read", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const item = documentProposalItemId("docs/guide.md", sha256(Buffer.from(GUIDE)));
    const decline = { id: proposalId, reasonCode: "superseded" as const, sessionDigest, now: at };
    await withStore(root, async (storage) => {
      const read = {
        storage,
        evidenceRoot: root,
        executionRoot: root,
        ...(await inspectDocumentProposals(storage, root)),
      };
      // Harvest stores other bytes for the same base after the command read the proposal.
      const replaced = await storeProposalContent(storage, item, root, STAGED);
      await expect(declineProposal(read, decline)).rejects.toMatchObject({
        code: "knowledge_proposal_changed",
      });
      expect(readKnowledgeStore(storage).items.get(item)?.contentHash).toBe(replaced);
      // Read again, the decline settles what the store holds now.
      const fresh = { ...read, ...(await inspectDocumentProposals(storage, root)) };
      expect(await declineProposal(fresh, decline)).toMatchObject({ declined: "superseded" });
      // That read, used once more, finds it settled by another writer.
      await expect(declineProposal(fresh, decline)).rejects.toMatchObject({
        code: "knowledge_proposal_settled",
      });
    });
    expect((await proposalEvents(root)).map((event) => event.state)).toEqual(["declined"]);
  });

  it("declines nothing when another writer settles the proposal just before the decline's lock", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const item = documentProposalItemId("docs/guide.md", sha256(Buffer.from(GUIDE)));
    await withStore(root, async (storage) => {
      const read = {
        storage,
        evidenceRoot: root,
        executionRoot: root,
        ...(await inspectDocumentProposals(storage, root)),
      };
      const [proposal] = read.proposals;
      // Another process's commit lands it as applied between the decline's read and its lock.
      let competing: Promise<unknown> | null = null;
      const raced = racedBy(storage, () => {
        competing = settleAppliedDocumentProposal(storage, {
          proposal: proposal!,
          sessionDigest: providerSessionDigest("claude", "another-session"),
          commitSha: "a".repeat(40),
          now: at,
        });
      });
      await expect(
        declineProposal(
          { ...read, storage: raced },
          { id: proposalId, reasonCode: "superseded", sessionDigest, now: at },
        ),
      ).rejects.toMatchObject({ code: "knowledge_proposal_settled" });
      expect(await competing).toBe("settled");
      // A write that settles what it read is refused once another writer replaced that item.
      const version = readKnowledgeStore(storage).version;
      const other = await storeProposalContent(storage, item, root, STAGED);
      await expect(
        writeKnowledge(storage, {
          request: {
            requestId: `kwr_${"6".repeat(24)}`,
            origin: "lervo",
            baseVersion: version,
            afterRequestIds: [],
            changes: [{ itemId: item, kind: "document_proposal", contentHash: null }],
          },
          contents: new Map(),
          writer: "local",
          now: at,
          whileItemsHold: new Map([[item, proposal!.itemContentHash]]),
        }),
      ).rejects.toMatchObject({ code: "knowledge_write_raced" });
      expect(readKnowledgeStore(storage).items.get(item)?.contentHash).toBe(other);
    });
    expect((await proposalEvents(root)).map((event) => event.state)).toEqual(["applied"]);
  });

  it("declines nothing when the decline's request was already applied to another change", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const item = documentProposalItemId("docs/guide.md", sha256(Buffer.from(GUIDE)));
    const decline = { id: proposalId, reasonCode: "superseded" as const, sessionDigest, now: at };
    await withStore(root, async (storage) => {
      const read = {
        storage,
        evidenceRoot: root,
        executionRoot: root,
        ...(await inspectDocumentProposals(storage, root)),
      };
      // The decline's request ID, read from a first attempt that is rolled back before it commits.
      let requestId = "";
      const rolledBack = new Proxy(storage, {
        get(target, key) {
          if (key !== "events") return Reflect.get(target, key, target) as unknown;
          return new Proxy(target.events, {
            get(events, name) {
              const value: unknown = Reflect.get(events, name, events);
              if (name !== "transact")
                return typeof value === "function" ? value.bind(events) : value;
              return (decide: Parameters<typeof events.transact>[0]) =>
                events.transact((transaction) =>
                  decide(
                    new Proxy(transaction, {
                      get(tx, member) {
                        if (member !== "append") return Reflect.get(tx, member, tx) as unknown;
                        return (event: { type: string; payload: { requestId?: string } }) => {
                          requestId = event.payload.requestId ?? "";
                          throw new Error("rolled back");
                        };
                      },
                    }),
                  ),
                );
            },
          });
        },
      });
      await expect(declineProposal({ ...read, storage: rolledBack }, decline)).rejects.toThrow(
        "rolled back",
      );
      expect(requestId).toMatch(/^kwr_[a-f0-9]{24}$/u);
      // An earlier write under that request ID, as the first decline's was on 0.90.0.
      const other = encodeDocumentProposal({
        schemaVersion: 1,
        path: "docs/other.md",
        baseHash: null,
        contentHash: sha256(Buffer.from(STAGED)),
        checkoutDigest: sha256(root),
        kinds: ["normalization"],
      });
      await storage.artifacts.put(Buffer.from(STAGED));
      const earlier = await writeKnowledge(storage, {
        request: {
          requestId,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [
            {
              itemId: documentProposalItemId("docs/other.md", null),
              kind: "document_proposal",
              contentHash: sha256(other),
            },
          ],
        },
        contents: new Map([[sha256(other), other]]),
        writer: "local",
        now: at,
      });
      expect(earlier.outcome).toBe("publish");
      // The replay removes nothing, and the decline says so instead of reporting it declined.
      const held = readKnowledgeStore(storage).items.get(item)?.contentHash;
      await expect(declineProposal(read, decline)).rejects.toThrow(
        `The proposal ${item} was not settled (already_applied).`,
      );
      expect(readKnowledgeStore(storage).items.get(item)?.contentHash).toBe(held);
    });
    expect(await proposalEvents(root)).toEqual([]);
  });

  it("records aged once after 7 days unapplied and raises it as Lervo debt", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const sixDays = new Date(at.getTime() + 6 * 86_400_000);
    const eightDays = new Date(at.getTime() + 8 * 86_400_000);
    expect(
      await withStore(root, (storage) => recordAgedDocumentProposals(storage, root, sixDays)),
    ).toBe(0);
    expect(
      await withStore(root, (storage) => recordAgedDocumentProposals(storage, root, eightDays)),
    ).toBe(1);
    expect(
      await withStore(root, (storage) => recordAgedDocumentProposals(storage, root, eightDays)),
    ).toBe(0);
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "aged", kind: "normalization" }),
    ]);
    const attention = await readKnowledgeProposalAttention(root, root, eightDays);
    expect(attention.aged).toEqual({ count: 1, since: expect.any(String) });
    const [item] = knowledgeProposalAttentionItems(attention);
    expect(item).toMatchObject({ kind: "knowledge_proposal_aged", state: "lervo_debt", count: 1 });
    expect(attentionLervoDebt(item!)).toMatchObject({ reason: "knowledge_proposal_aged" });
    // A proposal no longer pending, because the base branch's document moved on, does not age.
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "commit", "--quiet", "-am", "docs: move on");
    land(root);
    expect((await readKnowledgeProposalAttention(root, root, eightDays)).aged).toBeNull();
  });

  it("lists a touched and an aged proposal in one session each under its own heading", async () => {
    const { root, proposalIds } = await checkoutWithProposal(PROPOSED, [
      "docs/guide.md",
      "docs/notes.md",
    ]);
    const eightDays = new Date(at.getTime() + 8 * 86_400_000);
    // Both proposals are 8 days old; only docs/guide.md is touched by this change.
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const answer = await offer(root, eightDays);
    expect(answer).toMatchObject({ status: "offered" });
    if (answer.status !== "offered") return;
    expect(answer.proposalIds.toSorted()).toEqual(proposalIds.toSorted());
    const sections = answer.text.split(/\n(?=Lervo holds )/);
    expect(sections).toHaveLength(2);
    const [touched, aged] = sections;
    expect(touched).toMatch(/^Lervo holds reviewed proposals for documents this change touches /);
    expect(touched).toContain("\n- docs/guide.md (");
    expect(touched).not.toContain("docs/notes.md");
    expect(aged).toMatch(
      /^Lervo holds reviewed proposals unapplied for 7 days or more for documents no pull request touched /,
    );
    expect(aged).toContain("\n- docs/notes.md (");
    expect(aged).not.toContain("docs/guide.md");
  });

  it("offers a proposal aged 7 days to a session whose change does not touch its document, once", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const sixDays = new Date(at.getTime() + 6 * 86_400_000);
    const eightDays = new Date(at.getTime() + 8 * 86_400_000);
    await writeFile(join(root, "docs/other.md"), "# Other\n");
    git(root, "add", "docs/other.md");
    expect(await offer(root, sixDays)).toEqual({ status: "none" });
    const aged = await offer(root, eightDays);
    expect(aged).toMatchObject({ status: "offered", proposalIds: [proposalId] });
    expect(aged.status === "offered" && aged.text).toContain("no pull request touched");
    expect(aged.status === "offered" && aged.text).not.toContain("this change touches");
    expect(await offer(root, eightDays)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "offered" }),
    ]);
    // A proposal no longer pending, because the base branch's document moved on, is not offered,
    // even to a session it was never offered to.
    await recordHostedLaunch(hostedLaunchRecordsPath(), {
      schemaVersion: 1,
      workspaceId: `wsp_${"f".repeat(24)}`,
      sessionId: "session-other",
      provider: "claude",
      projectId: "prj_store_fixture",
      branch: "main",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: at.toISOString(),
      agentId: AGENT,
    });
    const other = () =>
      offerDocumentProposals({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-other",
        now: eightDays,
      });
    expect(await other()).toMatchObject({ status: "offered", proposalIds: [proposalId] });
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "commit", "--quiet", "-am", "docs: move on");
    land(root);
    expect(await other()).toEqual({ status: "none" });
  });

  it("never passes an unreadable store or launch records as checked, and clears once one finishes", async () => {
    const { root } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const unreadable = await offer(root, at, {
      ...defaultProposalOfferPorts(),
      openStore: async () => {
        throw new Error("store does not open");
      },
    });
    expect(unreadable).toMatchObject({ status: "unchecked", reason: "knowledge_store_unreadable" });
    expect(unreadable.status === "unchecked" && unreadable.text).toContain("could not check");
    const records = await offer(root, at, {
      ...defaultProposalOfferPorts(),
      sessionAgent: async () => ({ status: "unreadable" }),
    });
    expect(records).toMatchObject({ status: "unchecked", reason: "launch_records_unreadable" });
    const attention = await readKnowledgeProposalAttention(root, root, at);
    expect(attention.unchecked).toMatchObject({ reason: "launch_records_unreadable", count: 2 });
    expect(knowledgeProposalAttentionItems(attention)).toEqual([
      expect.objectContaining({
        kind: "knowledge_proposal_unchecked",
        state: "lervo_debt",
        count: 2,
      }),
    ]);
    // A check that finishes clears the debt.
    expect(await offer(root)).toMatchObject({ status: "offered" });
    expect((await readKnowledgeProposalAttention(root, root, at)).unchecked).toBeNull();
  });

  it("offers at the PreToolUse of a commit the gates let run, and not again at a prompt", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const answer = async (command: string) => {
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: SESSION,
          toolName: "Bash",
          toolInput: { command },
          toolUseId: null,
          workingDirectory: root,
        },
        "claude",
        { cwd: root, stdout: (line) => out.push(line) },
        at,
      );
      return out.join("");
    };
    // A call that commits nothing is not offered anything.
    expect(await answer("git status")).not.toContain(proposalId);
    const commit = await answer("git commit -m 'docs: edit the guide'");
    expect(commit).toContain(proposalId);
    expect(JSON.parse(commit).hookSpecificOutput.permissionDecision).not.toBe("deny");
    expect(await atPrompt(root)).toBeNull();
  });

  const atPrompt = async (root: string, deadline = performance.now() + 60_000, shown = true) => {
    const offer = await proposalContextAtPrompt({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: SESSION,
      now: at,
      deadline,
    });
    if (shown) await offer.shown();
    return offer.text;
  };

  it("counts a proposal as shown only once it was, so a step that fails in between loses none", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    for (let failed = 0; failed < 2; failed += 1)
      expect(await atPrompt(root, undefined, false)).toContain(proposalId);
    expect(await proposalEvents(root)).toEqual([]);
    expect(await atPrompt(root)).toContain(proposalId);
    expect(await atPrompt(root)).toBeNull();
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "offered" }),
    ]);
  });

  it("does not count one whose prompt failed after its context was made", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const prompt = async () => {
      const { value, out } = io(root);
      const stdin = { hook_event_name: "UserPromptSubmit", session_id: SESSION, prompt: "Go on." };
      await runCli(["terminal", "hook", "--provider", "claude", "--contract", "2"], {
        ...value,
        stdin: async () => JSON.stringify(stdin),
      });
      return out.join("");
    };
    // The receipt that is written after the context was made cannot be.
    const receipts = join(root, ".lervo/state/terminal-integration");
    await rm(receipts, { recursive: true, force: true });
    await mkdir(join(root, ".lervo/state"), { recursive: true });
    await writeFile(receipts, "not a directory");
    const failed = await prompt();
    expect(failed).not.toContain(proposalId);
    expect(await proposalEvents(root)).toEqual([]);
    await rm(receipts);
    expect(await prompt()).toContain(proposalId);
  });

  it("shows a proposal no commit was offered at the session's next prompt, once", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    expect(await atPrompt(root)).toBeNull();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    expect(await atPrompt(root)).toContain(proposalId);
    expect(await atPrompt(root)).toBeNull();
    // It stays in the store until a commit applies it or an agent declines it.
    expect(await documentProposals(root)).toHaveLength(1);
  });

  it("never refuses the end of a turn for a proposal, and shows it in the next turn", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    const hook = async (event: "UserPromptSubmit" | "Stop", again = false) => {
      const { value, out, err } = io(root);
      const stdin = {
        hook_event_name: event,
        session_id: SESSION,
        ...(event === "Stop"
          ? { stop_hook_active: again, last_assistant_message: "Done." }
          : { prompt: "Go on." }),
      };
      const code = await runCli(["terminal", "hook", "--provider", "claude", "--contract", "2"], {
        ...value,
        stdin: async () => JSON.stringify(stdin),
      });
      expect(code, err.join("")).toBe(0);
      return out.join("");
    };
    expect(await hook("UserPromptSubmit")).not.toContain(proposalId);
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    expect(await hook("Stop")).toBe("");
    expect(await hook("Stop", true)).toBe("");
    expect(await proposalEvents(root)).toEqual([]);
    // A prompt whose context could not be made shows nothing, so it does not count as an offer.
    const degraded = await hook("UserPromptSubmit");
    expect(degraded).toContain("Lervo context degraded");
    expect(degraded).toContain("lervo work list");
    expect(degraded).not.toContain(proposalId);
    expect(await proposalEvents(root)).toEqual([]);
    await rm(join(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
    expect(await hook("UserPromptSubmit")).toContain(proposalId);
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "offered" }),
    ]);
  });

  it("shows it at a later prompt when there was no time to show it", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    for (const deadline of [performance.now() - 1, performance.now() + 1]) {
      expect(await atPrompt(root, deadline)).toContain("knowledge_proposal_check_timed_out");
      expect(await proposalEvents(root)).toEqual([]);
    }
    expect(await atPrompt(root)).toContain(proposalId);
  });

  async function preToolUse(root: string, command: string): Promise<string> {
    const out: string[] = [];
    await answerKnowledgeHook(
      {
        event: "PreToolUse",
        providerSessionId: SESSION,
        toolName: "Bash",
        toolInput: { command },
        toolUseId: null,
        workingDirectory: root,
      },
      "claude",
      { cwd: root, stdout: (line) => out.push(line) },
      at,
    );
    return out.join("");
  }

  it.each([
    ["git add docs/guide.md && git commit -q -m 'docs: edit'"],
    ["git commit -q -am 'docs: edit'"],
    ["git commit -q docs/guide.md -m 'docs: edit'"],
  ])("offers a commit that stages in the same command: %s", async (command) => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    const before = await preToolUse(root, command);
    execFileSync("sh", ["-c", command], {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@lervo.invalid",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@lervo.invalid",
      },
    });
    // Nothing was staged before the command; the branch's commit touches the document after it,
    // so the turn ends and the next one shows the proposal.
    expect(before).not.toContain(proposalId);
    expect(await atPrompt(root)).toContain(proposalId);
  });

  it("carries a proposal Prettier would reformat through apply, format:check, and settling", async () => {
    // Prettier writes `-` bullets with one space; Lervo reviewed these bytes as they are.
    const unformatted = "# Guide\n\n*  First line, normalized.\n\nSecond line.\n";
    const { root, proposalId } = await checkoutWithProposal(unformatted);
    expect(await prettier.check(unformatted, { parser: "markdown" })).toBe(false);
    // As after the cleanup: store authority, and the guide frozen in a schema 1 block.
    const policy = join(root, ".lervo/knowledge/policy.yaml");
    await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
    const schema1 =
      "node_modules/\n# lervo:begin knowledge-format-frozen schema=1\n/docs/guide.md\n# lervo:end knowledge-format-frozen\n";
    await writeFile(join(root, ".prettierignore"), schema1);
    git(root, "commit", "--quiet", "-am", "chore: knowledge store cleanup");
    land(root);
    expect(await runKnowledgeProposal(["apply", proposalId], io(root).value)).toBe(0);
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(unformatted);
    // The line stays, with the applied bytes' hash: format:check passes and Prettier skips it.
    expect(
      knowledgeFrozenListEntries(await readFile(join(root, ".prettierignore"), "utf8")),
    ).toEqual([{ path: "docs/guide.md", contentHash: sha256(unformatted) }]);
    expect(
      await frozenFormatListProblems(
        root,
        async () => ["docs/guide.md", ".prettierignore"],
        async () => ["docs/guide.md"],
      ),
    ).toEqual([]);
    expect(
      (
        await prettier.getFileInfo(join(root, "docs/guide.md"), {
          ignorePath: join(root, ".prettierignore"),
        })
      ).ignored,
    ).toBe(true);
    git(root, "commit", "--quiet", "-am", "docs: apply the stored proposal");
    const commit = land(root);
    // The committed bytes are the proposal's own, so it settles as applied.
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied", commitSha: commit }),
    ]);
  });

  it("keeps a tool call the reading could not classify unchecked, never passed", async () => {
    const { root } = await checkoutWithProposal();
    const classify = vi.spyOn(claudeKnowledge, "toolCalls").mockImplementation(() => {
      throw new Error("unclassifiable");
    });
    try {
      expect(await preToolUse(root, "git commit -q -am 'docs: edit'")).toContain(
        "tool_call_unclassified",
      );
    } finally {
      classify.mockRestore();
    }
    expect((await readKnowledgeProposalAttention(root, root, at)).unchecked).toMatchObject({
      reason: "tool_call_unclassified",
      count: 1,
    });
  });
});

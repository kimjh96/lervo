// Offering stored document proposals at the commit gate and Stop, and recording what follows
// (ADR-0687, delivery.md "Proposals for repository documents"): offered once per session, applied
// with its commit, declined with a reason, aged after 7 days, and never passed when unchecked.
import { readFile, rm, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeFrozenListPaths,
  sha256,
  withKnowledgeFrozenList,
} from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  documentProposalEventId,
  documentProposalItemId,
  encodeDocumentProposal,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { recordAgedDocumentProposals } from "../../../packages/repository-knowledge-runtime/src/knowledge-proposal-lifecycle.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { providerSessionDigest } from "../src/hosted-session-events.js";
import {
  knowledgeProposalAttentionItems,
  readKnowledgeProposalAttention,
} from "../src/knowledge-proposal-attention.js";
import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import {
  offerDocumentProposals,
  defaultProposalOfferPorts,
} from "../src/knowledge-proposal-offer.js";
import { attentionLervoDebt } from "../src/repository-health-lervo-debt.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { gateStop } from "../src/terminal-stop-decision.js";
import { proposalStopAnswer } from "../src/terminal-proposal-gate.js";
import type { CliIo } from "../src/types.js";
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

/** A checkout at store authority with one pending normalization proposal for docs/guide.md. */
async function checkoutWithProposal(): Promise<{ root: string; proposalId: string }> {
  const root = await storeRepository(roots, { "docs/guide.md": GUIDE });
  const forge = new FakeForge();
  const proposalId = await withStore(root, async (storage) => {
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
    const proposed = Buffer.from(PROPOSED);
    await storage.artifacts.put(base);
    await storage.artifacts.put(proposed);
    const bytes = encodeDocumentProposal({
      schemaVersion: 1,
      path: "docs/guide.md",
      baseHash: sha256(base),
      contentHash: sha256(proposed),
      checkoutDigest: sha256(root),
      kinds: ["normalization"],
    });
    const itemId = documentProposalItemId("docs/guide.md", sha256(base));
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"7".repeat(24)}`,
        origin: "lervo",
        baseVersion: readKnowledgeStore(storage).version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "document_proposal", contentHash: sha256(bytes) }],
      },
      contents: new Map([[sha256(bytes), bytes]]),
      writer: "local",
      now: at,
    });
    return documentProposalEventId(itemId);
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
  return { root, proposalId };
}

async function proposalEvents(root: string) {
  return withStore(root, async (storage) =>
    storage.events
      .list({ types: ["knowledge.proposal.recorded"], limit: 100 })
      .map((event) => event.payload as Record<string, unknown>)
      .filter((payload) => payload.state !== "stored"),
  );
}

function offer(root: string, now = at, ports = defaultProposalOfferPorts()) {
  return offerDocumentProposals({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: SESSION,
    now,
    ports,
  });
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
    // At Stop the offer refuses the turn once; a turn with nothing to offer ends as before.
    expect(proposalStopAnswer(first, "earlier")).toEqual({
      blockReason: first.status === "offered" ? first.text : null,
      systemMessage: null,
    });
    expect(proposalStopAnswer({ status: "none" }, "earlier")).toEqual({
      blockReason: null,
      systemMessage: "earlier",
    });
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
    // The merge holds the agent's change and the proposal; the frozen-list line went with it.
    expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(
      "# Guide\n\nFirst line, normalized.\n\nSecond line, edited by the agent.\n",
    );
    expect(knowledgeFrozenListPaths(await readFile(join(root, ".prettierignore"), "utf8"))).toEqual(
      ["docs/other.md"],
    );
    git(root, "commit", "--quiet", "-am", "docs: apply the stored proposal");
    const commit = git(root, "rev-parse", "HEAD").trim();
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied", sessionDigest, commitSha: commit }),
    ]);
    // Applied, the proposal left the store.
    expect(
      (
        await withStore(root, async (storage) => [...readKnowledgeStore(storage).items.values()])
      ).filter((item) => item.kind === "document_proposal"),
    ).toEqual([]);
  });

  it("records a proposal a commit applied by hand once the committed bytes equal it", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), PROPOSED);
    git(root, "commit", "--quiet", "-am", "docs: normalize by hand");
    expect(await offer(root)).toEqual({ status: "none" });
    expect(await proposalEvents(root)).toEqual([
      expect.objectContaining({ proposalId, state: "applied" }),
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
    // A proposal no longer pending here, because the document moved on, does not age.
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "commit", "--quiet", "-am", "docs: move on");
    expect((await readKnowledgeProposalAttention(root, root, eightDays)).aged).toBeNull();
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
    // At Stop an unchecked gate lets the turn end and says so.
    expect(proposalStopAnswer(unreadable, null)).toEqual({
      blockReason: null,
      systemMessage: unreadable.status === "unchecked" ? unreadable.text : null,
    });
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

  it("offers at the PreToolUse of a commit the gates let run, and at a Stop they let end", async () => {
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
    // Offered at the commit gate, the same session is not refused at Stop for it again.
    const roots = { evidenceRoot: root, executionRoot: root };
    const input = { providerSessionId: SESSION, providerTurnId: null };
    expect(await gateStop(input, "claude", roots, null)).toMatchObject({ blockReason: null });
    // A conversation that refuses the turn is answered first, and no offer joins its refusal.
    expect(await gateStop(input, "claude", roots, "reconcile first")).toEqual({
      blockReason: "reconcile first",
      systemMessage: null,
    });
  });

  it("refuses a Stop once to offer a proposal no earlier gate offered this session", async () => {
    const { root, proposalId } = await checkoutWithProposal();
    await writeFile(join(root, "docs/guide.md"), STAGED);
    git(root, "add", "docs/guide.md");
    const roots = { evidenceRoot: root, executionRoot: root };
    const input = { providerSessionId: SESSION, providerTurnId: null };
    const first = await gateStop(input, "claude", roots, null);
    expect(first.blockReason).toContain(proposalId);
    expect((await gateStop(input, "claude", roots, null)).blockReason).toBeNull();
  });
});

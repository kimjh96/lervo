// The commands that read and act on the knowledge store view a background cycle leaves: attention,
// `lervo knowledge proposal apply`, and `lervo knowledge freshness`.
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type DocumentFreshnessCandidateV1 } from "@lervo/repository-knowledge";
import {
  documentFreshnessAttentionSources,
  inspectDocumentProposals,
  knowledgeStoreViewLocation,
  readDocumentProposalContent,
  readKnowledgeStoreViewSkips,
  withDocumentFreshnessOwnerLock,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readDocumentFreshnessAttention } from "../src/document-freshness-attention.js";
import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";
import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import { readKnowledgeStoreViewAttention } from "../src/knowledge-store-view-attention.js";
import { git, rulePath, storeRepository, write } from "./knowledge-store-fixture.js";
import {
  KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS,
  moveKnowledgeToStore,
  runKnowledgeCycle,
} from "./knowledge-store-view-cycle.js";
import { bridge } from "./knowledge-uncommitted-setup-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-store-view-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const GUIDE = "# Guide\n\nOld first line.\n\nOld second line.\n";
const LAYOUT = ".lervo/knowledge/document-layout.yaml";
const LAYOUT_MOVED = "docs/guides/guide.md";
const now = () => new Date("2026-12-02T09:00:00.000Z");

/** A repository whose knowledge moved to the store, with its cleanup merged. */
async function moved(): Promise<string> {
  const root = await storeRepository(roots, {
    "docs/guide.md": GUIDE,
    // A cycle writes this entrypoint itself where a repository has none.
    "README.md": "# Checkout\n",
  });
  await moveKnowledgeToStore(root);
  return root;
}

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** The store's proposals with the text each one gives its file. */
const proposals = (root: string) =>
  withStore(root, async (store) =>
    Promise.all(
      (await inspectDocumentProposals(store, root)).proposals.map(async (proposal) => {
        const content = await readDocumentProposalContent(store, proposal);
        return { ...proposal, text: content === null ? null : new TextDecoder().decode(content) };
      }),
    ),
  );

const candidatePath = (candidateId: string) =>
  `.lervo/state/knowledge/freshness-candidates/${candidateId.slice(7, 9)}/${candidateId}.json`;
const writeCandidate = (root: string, candidate: DocumentFreshnessCandidateV1) =>
  write(root, candidatePath(candidate.candidateId), `${JSON.stringify(candidate)}\n`);

/** The state file a freshness cycle leaves; without `debt`, the file of a cycle that saw none. */
const writeCycleState = (
  root: string,
  state: { lastCycleAt?: string; staleCount?: number; debt?: readonly object[] },
) =>
  write(
    root,
    ".lervo/state/knowledge/freshness-cycle.json",
    `${JSON.stringify({
      schemaVersion: 1,
      observationKey: null,
      findingsDigest: null,
      firstSeen: {},
      budget: { day: "", tokensUsed: 0, attempts: 0, verified: 0 },
      summary: {
        staleCount: state.staleCount ?? 0,
        safetyCount: 0,
        firstSafetyPath: null,
        awaitingReviewCount: 0,
        appliedRecentPaths: [],
        blocked: false,
      },
      lastCycleAt: state.lastCycleAt ?? null,
      ...(state.debt === undefined ? {} : { debt: state.debt }),
    })}\n`,
  );

describe(
  "the commands on a knowledge store view",
  { timeout: KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS },
  () => {
    it("leaves rule files to attention, once per path and content", async () => {
      const root = await moved();
      const viewRoot = await runKnowledgeCycle(root);
      await writeFile(join(viewRoot, rulePath), "# Rewritten rule\n");
      await runKnowledgeCycle(root);
      const location = knowledgeStoreViewLocation(await realpath(root));
      const first = await readKnowledgeStoreViewSkips(location);
      expect(first?.skipped.map((skip) => [skip.path, skip.reason])).toEqual([
        [rulePath, "knowledge_store_view_rule_effect"],
      ]);
      await writeFile(join(viewRoot, rulePath), "# Rewritten rule\n");
      await runKnowledgeCycle(root);
      expect((await readKnowledgeStoreViewSkips(location))?.skipped).toEqual(first?.skipped);
      expect((await readKnowledgeStoreViewAttention(root)).map((issue) => issue.code)).toEqual([
        "knowledge_store_view_rule_effect",
      ]);
      expect(await proposals(root)).toEqual([]);
    });

    it("proposes Lervo's own layout move and bridge update, which land once applied (pli_125217f2)", async () => {
      const root = await moved();
      const viewRoot = await runKnowledgeCycle(root);
      // A layout move: the guide moves into a folder that does not exist yet, as its record says.
      await mkdir(join(viewRoot, "docs/guides"), { recursive: true });
      await rename(join(viewRoot, "docs/guide.md"), join(viewRoot, LAYOUT_MOVED));
      const layout = `${await readFile(join(viewRoot, LAYOUT), "utf8")}# The guide moved.\n`;
      await writeFile(join(viewRoot, LAYOUT), layout);
      // A bridge update: the entrypoint a provider reads by path, and the record that binds it.
      const record = await bridge(viewRoot);
      const recordText = await readFile(join(viewRoot, record), "utf8");
      const entrypointText = await readFile(join(viewRoot, "CLAUDE.md"), "utf8");
      await runKnowledgeCycle(root);
      const stored = await proposals(root);
      expect(
        stored.map((proposal) => [proposal.path, proposal.baseHash === null, proposal.text]),
      ).toEqual(
        expect.arrayContaining([
          [LAYOUT, false, layout],
          [record, true, recordText],
          ["CLAUDE.md", true, entrypointText],
          ["docs/guide.md", false, null],
          [LAYOUT_MOVED, true, GUIDE],
        ]),
      );
      expect(stored).toHaveLength(5);
      await withStore(root, async (store) => {
        expect(
          store.events
            .list({ afterSeq: 0, limit: 500, types: ["knowledge.proposal.recorded"] })
            .map((event) => (event.payload as { state: string }).state),
        ).toEqual(stored.map(() => "stored"));
      });
      // Nothing reached the checkout until each proposal is applied.
      expect(await readFile(join(root, "docs/guide.md"), "utf8")).toBe(GUIDE);
      for (const proposal of stored) {
        const err: string[] = [];
        const io = {
          cwd: root,
          stdin: async () => "",
          stdout: () => undefined,
          stderr: (line: string) => err.push(line),
        };
        expect(await runKnowledgeProposal(["apply", proposal.proposalId], io), err.join("")).toBe(
          0,
        );
      }
      expect(await exists(join(root, "docs/guide.md"))).toBe(false);
      expect(await readFile(join(root, LAYOUT_MOVED), "utf8")).toBe(GUIDE);
      expect(await readFile(join(root, LAYOUT), "utf8")).toBe(layout);
      expect(await readFile(join(root, record), "utf8")).toBe(recordText);
      expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(entrypointText);
    });

    it("reads and acknowledges freshness state in the view the stage writes, not the checkout", async () => {
      const root = await moved();
      const viewRoot = await runKnowledgeCycle(root);
      const at = now().toISOString();
      // The view holds the document the stage read, so a diff is drawn from its bytes.
      const viewGuide = "# View guide\n\nOld first line.\n";
      await writeFile(join(viewRoot, "docs/guide.md"), viewGuide);
      const candidate = (
        candidateId: string,
        state: DocumentFreshnessCandidateV1["state"],
      ): DocumentFreshnessCandidateV1 => ({
        schemaVersion: 1,
        candidateId,
        generationId: "kfg_aaaaaaaaaaaaaaaaaaaaaaaa",
        findingDigest: `sha256:${"1".repeat(64)}`,
        bundleHash: `sha256:${"2".repeat(64)}`,
        documentPath: "docs/guide.md",
        sourceHash: sha256(viewGuide),
        priorityClass: "entrypoint",
        operation: "edit",
        hunks: [
          {
            hunkId: "kfh_aaaaaaaaaaaaaaaa",
            range: { startByte: 0, endByte: 12 },
            beforeHash: sha256("# View guide"),
            replacement: "# Guide",
            changeClass: "factual_reference",
            ownership: "user_owned",
            managedBlockId: null,
            authorityRequired: "none",
            crossCheckRequired: false,
            claims: [],
          },
        ],
        archive: null,
        explanation: null,
        reasonsAddressed: ["reference_target_missing"],
        authorityRequired: "none",
        state,
        checks: [],
        crossCheck: "unavailable",
        evidenceCount: 1,
        evidenceTruncated: false,
        beforeBytesRef: null,
        afterHash: `sha256:${"7".repeat(64)}`,
        appliedHash: null,
        appliedHunkIds: [],
        pendingHunkIds: [],
        tokensObserved: 1500,
        rejection: null,
        approval:
          state === "applied"
            ? {
                approvalSource: "lervo_managed",
                approvalRef: `sha256:${"7".repeat(64)}`,
                reviewer: "cross_check run_freshness_eeeeeeeeeeeeeeeeeeeeeeee",
                approvedAt: at,
              }
            : null,
        commitHash: null,
        acknowledgedAt: null,
        detectedAt: at,
        createdAt: at,
        updatedAt: at,
      });
      const inView = `kfresh_${"a".repeat(24)}`;
      const heldInView = `kfresh_${"c".repeat(24)}`;
      await writeCandidate(viewRoot, candidate(inView, "applied"));
      await writeCandidate(viewRoot, candidate(heldInView, "verified_pending_cross_check"));
      // The checkout's own state froze when the stage moved to the view; nothing reads it now.
      await writeCandidate(root, candidate(`kfresh_${"b".repeat(24)}`, "applied"));
      for (const frozen of ["d", "e"])
        await writeCandidate(
          root,
          candidate(`kfresh_${frozen.repeat(24)}`, "verified_pending_cross_check"),
        );
      const debt = (documentPath: string) => ({
        findingDigest: `sha256:${"6".repeat(64)}`,
        documentPath,
        candidateId: inView,
        reason: "budget_exceeded" as const,
        since: at,
        attempts: 1,
        retryAt: at,
      });
      await writeCycleState(viewRoot, {
        staleCount: 2,
        debt: [debt("docs/guide.md")],
      });
      await writeCycleState(root, {
        staleCount: 9,
        debt: [debt("docs/frozen.md")],
      });
      const sources = await documentFreshnessAttentionSources(root, now());
      expect(sources.applied.map(({ candidateId }) => candidateId)).toEqual([inView]);
      expect(sources.debt.map(({ documentPath }) => documentPath)).toEqual(["docs/guide.md"]);
      let output = "";
      const io = {
        cwd: root,
        stdout: (text: string) => void (output += text),
        stderr: (text: string) => void (output += text),
      } as never;
      expect(await runKnowledgeFreshness(["status", "--json"], io), output).toBe(0);
      expect(JSON.parse(output)).toMatchObject({
        counts: { byState: { applied: 1, verified_pending_cross_check: 1 } },
        oldestOpen: { candidateId: heldInView },
        summary: { staleCount: 2, awaitingReviewCount: 1 },
      });
      output = "";
      expect(await runKnowledgeFreshness(["review", "--json"], io), output).toBe(0);
      const listed = (JSON.parse(output) as { candidates: { candidateId: string }[] }).candidates;
      expect(listed.map(({ candidateId }) => candidateId)).toEqual([heldInView]);
      output = "";
      expect(await runKnowledgeFreshness(["review", heldInView, "--json"], io), output).toBe(0);
      expect((JSON.parse(output) as { diff: string }).diff).toContain("-# View guide\n+# Guide");
      output = "";
      expect(await runKnowledgeFreshness(["acknowledge", inView], io), output).toBe(0);
      const acknowledged = JSON.parse(
        await readFile(join(viewRoot, candidatePath(inView)), "utf8"),
      );
      expect(acknowledged.acknowledgedAt).toEqual(expect.any(String));
      // An apply under store authority is a proposal; undoing it is declining that proposal.
      output = "";
      expect(await runKnowledgeFreshness(["revert", inView], io)).toBe(1);
      expect(output).toContain("lervo knowledge proposal decline");
      // One candidate that does not read fails each list with its code, never a shorter list.
      const broken = candidatePath(`kfresh_${"f".repeat(24)}`);
      await write(viewRoot, broken, "{broken");
      for (const action of ["status", "review"]) {
        output = "";
        expect(await runKnowledgeFreshness([action], io), action).toBe(1);
        expect(output).toContain(`freshness_state_unreadable: ${broken}`);
      }
      expect(await readDocumentFreshnessAttention(root, now())).toBeNull();
      expect(await readFile(join(viewRoot, broken), "utf8")).toBe("{broken");
    });

    it("reads the main checkout's view from a linked worktree, which runs no stage (pli_7b7f1e99)", async () => {
      const root = await moved();
      const viewRoot = await runKnowledgeCycle(root);
      const linked = resolve(root, "..", `${resolve(root).split("/").pop()}-linked`);
      roots.push(linked);
      git(root, "worktree", "add", "--quiet", "--detach", linked);
      const at = now().toISOString();
      await writeCycleState(viewRoot, {
        lastCycleAt: at,
        debt: [
          {
            findingDigest: `sha256:${"6".repeat(64)}`,
            documentPath: "docs/guide.md",
            candidateId: `kfresh_${"a".repeat(24)}`,
            reason: "budget_exceeded",
            since: at,
            attempts: 1,
            retryAt: at,
          },
        ],
      });
      // The linked worktree's own state, which no stage writes, is never read.
      await writeCycleState(linked, { lastCycleAt: at });
      const sources = await documentFreshnessAttentionSources(linked, now());
      expect(sources.debt.map(({ documentPath }) => documentPath)).toEqual(["docs/guide.md"]);
      let output = "";
      const io = (cwd: string) =>
        ({
          cwd,
          stdout: (text: string) => void (output += text),
          stderr: (text: string) => void (output += text),
        }) as never;
      expect(await runKnowledgeFreshness(["status", "--json"], io(linked)), output).toBe(0);
      expect(JSON.parse(output)).toMatchObject({
        lastCycleAt: at,
        debt: [{ documentPath: "docs/guide.md", reason: "budget_exceeded" }],
      });
      output = "";
      expect(await runKnowledgeFreshness(["status"], io(linked)), output).toBe(0);
      expect(output).toContain("Lervo debt 1");
      expect(output).toContain("Lervo debt docs/guide.md · budget_exceeded");
      // A decision from the linked worktree waits on the main checkout's lock, as its stage does.
      output = "";
      const busy = await withDocumentFreshnessOwnerLock(root, () =>
        runKnowledgeFreshness(["acknowledge", `kfresh_${"f".repeat(24)}`], io(linked)),
      );
      expect(busy, output).toBe(1);
      expect(output).toContain("The knowledge worker holds the repository lock");
      // The view, and a workspace inside it, have the repository route and read their own state.
      const workspace = join(viewRoot, ".lervo/state/knowledge/workspaces/w1");
      git(root, "worktree", "add", "--quiet", "--detach", workspace);
      await writeCycleState(workspace, {});
      await writeCycleState(viewRoot, { lastCycleAt: at });
      for (const [own, debt] of [
        [viewRoot, "Lervo debt 0 (no owner action)"],
        [workspace, "Lervo debt not observed: no cycle ran here"],
      ] as const) {
        output = "";
        expect(await runKnowledgeFreshness(["status"], io(own)), output).toBe(0);
        expect(output).toContain(debt);
      }
    });
  },
);

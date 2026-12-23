// The instruction bridge record in a convergence view (ADR-0912): the view starts from a record
// that names the entrypoints its base holds, harvest proposes the record with its entrypoint, and a
// stored record proposal that is missing or wrong is settled by the next harvest. The bridge plan, harvest, and proposal command are
// the real ones.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeInstructionBridgePlan,
  createKnowledgeInstructionBridgePlan,
  lintRepositoryKnowledge,
  sha256,
} from "@lervo/repository-knowledge";
import { inspectDocumentProposals } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readDocumentProposals } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-document-proposal.js";
import { harvestKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest.js";
import {
  readKnowledgeStore,
  writeKnowledge,
} from "../../../packages/repository-knowledge-runtime/src/knowledge-store.js";
import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { declineProposal, runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import { git, storeRepository } from "./knowledge-store-fixture.js";

const COMMITTED = "# Agents\n\nCommitted.\n";
const REWRITTEN = "# Agents\n\nRewritten by Lervo.\n";
const DEVELOPER = "# Agents\n\nWritten by the developer.\n";
const now = () => new Date("2026-12-02T09:00:00.000Z");

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-view-bridge-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

type View = Awaited<ReturnType<typeof syncKnowledgeStoreView>>;
const sync = (root: string) => withStore(root, (store) => syncKnowledgeStoreView(root, store));
const harvest = (root: string, location: View) =>
  withStore(root, (storage) => harvestKnowledgeStoreView({ location, storage, now }));
const inspect = (root: string) =>
  withStore(root, async (store) => (await inspectDocumentProposals(store, root)).proposals);

function commit(root: string, message: string): void {
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", message);
  git(root, "push", "--quiet", "origin", "HEAD:main");
}

/** Runs the bridge stage in `root`. */
async function bridge(root: string): Promise<void> {
  const plan = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  if (plan.status === "current") return;
  await applyKnowledgeInstructionBridgePlan({
    plan,
    ...(plan.operations.some((operation) => operation.path === "CLAUDE.md")
      ? { approvedOperationId: plan.operationId, approvedHash: plan.approvalHash }
      : {}),
    now: now(),
    recordApplied: () => undefined,
  });
}

/** A committed bridge between `AGENTS.md` and `CLAUDE.md`, and the path of its record. */
async function bridged(): Promise<{ root: string; record: string }> {
  const root = await storeRepository(roots, { "AGENTS.md": COMMITTED });
  // The fixture's stand-in lineage is no readable artifact, and the bridge plan scans them all.
  await rm(join(root, ".lervo/knowledge/source-lineage"), { recursive: true });
  await bridge(root);
  commit(root, "chore: bridge");
  return {
    root,
    record: git(root, "ls-files", ".lervo/knowledge/instruction-bridges").trim(),
  };
}

/** The same repository after a view rewrote `AGENTS.md`: the entrypoint and record are proposed. */
async function rewritten(): Promise<{ root: string; record: string }> {
  const { root, record } = await bridged();
  const { viewRoot } = await sync(root);
  await writeFile(join(viewRoot, "AGENTS.md"), REWRITTEN);
  await bridge(viewRoot);
  expect(await harvest(root, await sync(root))).toMatchObject({ status: "stored", proposals: 2 });
  expect((await inspect(root)).map((proposal) => proposal.path).sort()).toEqual([
    record,
    "AGENTS.md",
  ]);
  return { root, record };
}

const bridgeIssues = async (root: string) =>
  (await lintRepositoryKnowledge(root)).issues
    .map((issue) => issue.code)
    .filter((code) => code.startsWith("instruction_bridge"));

describe("the instruction bridge record in a convergence view (ADR-0912)", () => {
  it("proposes the record with an entrypoint that was changed alone, and applying both binds it", async () => {
    const { root, record } = await bridged();
    const view = await sync(root);
    await writeFile(join(view.viewRoot, "AGENTS.md"), REWRITTEN);
    expect(await harvest(root, view)).toMatchObject({ versions: 1, proposals: 2 });
    expect(await harvest(root, await sync(root))).toEqual({ status: "unchanged" });
    const proposals = await inspect(root);
    expect(proposals.map((proposal) => proposal.path).sort()).toEqual([record, "AGENTS.md"]);
    for (const proposal of proposals) await apply(root, proposal.proposalId);
    expect(await bridgeIssues(root)).toEqual([]);
  });

  it("proposes the record an entrypoint's stored proposal lacks", async () => {
    const { root, record } = await rewritten();
    await withStore(root, (storage) => withdraw(storage, record));
    expect((await inspect(root)).map((proposal) => proposal.path)).toEqual(["AGENTS.md"]);
    expect(await harvest(root, await sync(root))).toMatchObject({ versions: 1, proposals: 1 });
    expect((await inspect(root)).map((proposal) => proposal.path)).toContain(record);
    expect(await harvest(root, await sync(root))).toEqual({ status: "unchanged" });
  });

  it.each([
    { written: "alone", stage: async () => undefined },
    { written: "by the bridge stage with its record", stage: bridge },
  ])("proposes no record for declined entrypoint bytes written $written", async ({ stage }) => {
    const { root } = await rewritten();
    for (const proposal of await inspect(root))
      if (proposal.path === "AGENTS.md")
        await withStore(root, (storage) => decline(storage, root, proposal.proposalId));
    await harvest(root, await sync(root));
    const view = await sync(root);
    await writeFile(join(view.viewRoot, "AGENTS.md"), REWRITTEN);
    await stage(view.viewRoot);
    expect(await harvest(root, view)).toMatchObject({ versions: 0, proposals: 0 });
    expect(await inspect(root)).toEqual([]);
  });

  it("names the entrypoint a pending proposal sets, and does not propose a declined record again", async () => {
    const { root, record } = await rewritten();
    const recordProposal = (await inspect(root)).find((proposal) => proposal.path === record)!;
    await withStore(root, (storage) => decline(storage, root, recordProposal.proposalId));
    const view = await sync(root);
    expect(await readFile(join(view.viewRoot, "AGENTS.md"), "utf8")).toBe(REWRITTEN);
    expect(await readFile(join(view.viewRoot, record), "utf8")).toContain(sha256(REWRITTEN));
    expect(await harvest(root, view)).toMatchObject({ versions: 0, proposals: 0 });
    expect((await inspect(root)).map((proposal) => proposal.path)).toEqual(["AGENTS.md"]);
  });

  it("leaves a committed record as the repository holds it when no proposal touches it", async () => {
    const { root, record } = await bridged();
    await writeFile(join(root, "AGENTS.md"), DEVELOPER);
    commit(root, "docs: rewrite the instructions");
    const { viewRoot } = await sync(root);
    expect(await readFile(join(viewRoot, record))).toEqual(await readFile(join(root, record)));
  });

  it("withdraws the record's proposal once its entrypoint's proposal is declined", async () => {
    const { root } = await rewritten();
    const entrypoint = (await inspect(root)).find((proposal) => proposal.path === "AGENTS.md")!;
    await withStore(root, (storage) => decline(storage, root, entrypoint.proposalId));
    expect(await harvest(root, await sync(root))).toMatchObject({ status: "stored" });
    expect(await inspect(root)).toEqual([]);
    expect(await harvest(root, await sync(root))).toEqual({ status: "unchanged" });
    expect(await bridgeIssues(root)).toEqual([]);
  });

  it("corrects the record's proposal once a commit writes another entrypoint", async () => {
    const { root, record } = await rewritten();
    await writeFile(join(root, "AGENTS.md"), DEVELOPER);
    commit(root, "docs: rewrite the instructions");
    expect(await harvest(root, await sync(root))).toMatchObject({ status: "stored", proposals: 1 });
    expect(await harvest(root, await sync(root))).toEqual({ status: "unchanged" });
    expect(await bridgeIssues(root)).toEqual(["instruction_bridge_binding_stale"]);
    const proposal = (await inspect(root)).find((item) => item.path === record && item.pending)!;
    await apply(root, proposal.proposalId);
    expect(await bridgeIssues(root)).toEqual([]);
  });
});

async function apply(root: string, id: string): Promise<void> {
  const errors: string[] = [];
  const io = {
    cwd: root,
    stdin: async () => "",
    stdout: () => undefined,
    stderr: (line: string) => errors.push(line),
  };
  expect(await runKnowledgeProposal(["apply", id], io), errors.join("")).toBe(0);
}

/** Removes the pending proposal for `path`, as a store written before ADR-0912 lacks it. */
async function withdraw(storage: KnowledgeStoreStorage, path: string): Promise<void> {
  const ledger = readKnowledgeStore(storage);
  const { itemId } = (await readDocumentProposals(storage, ledger)).find(
    (proposal) => proposal.path === path,
  )!;
  await writeKnowledge(storage, {
    request: {
      requestId: `kwr_${"7".repeat(24)}`,
      origin: "lervo",
      baseVersion: ledger.version,
      afterRequestIds: [],
      changes: [{ itemId, kind: "document_proposal", contentHash: null }],
    },
    contents: new Map(),
    writer: "local",
    now: now(),
  });
}

async function decline(storage: KnowledgeStoreStorage, root: string, id: string): Promise<void> {
  const { proposals } = await inspectDocumentProposals(storage, root);
  await declineProposal(
    { storage, evidenceRoot: root, executionRoot: root, proposals },
    { id, reasonCode: "incorrect", sessionDigest: sha256("session"), now: now() },
  );
}

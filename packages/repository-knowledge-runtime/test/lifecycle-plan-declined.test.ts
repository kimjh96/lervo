// What a knowledge view writes into the entrypoint of its checkout, and whether a plan an agent
// declined runs again (ADR-1213). The store, the view, the plans, and the decline are the real ones.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  sha256,
} from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import {
  declineDocumentProposal,
  inspectDocumentProposals,
} from "../src/knowledge-proposal-lifecycle.js";
import { declinedPlanPaths } from "../src/lifecycle-plan-declined.js";
import { isolateKnowledgeStoreState, withStore } from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import { BRIDGE, GUIDE, moved, storeProposal, sync } from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

const IN_STORE = "read the current set with `lervo knowledge rules`";

/** The entrypoint a layout plan for `root` leaves there. */
async function entrypointAfterPlan(root: string): Promise<string> {
  const plan = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  const operation = plan.operations.find(({ path }) => path === "AGENTS.md");
  return operation !== undefined && "content" in operation
    ? String(operation.content)
    : await readFile(join(root, "AGENTS.md"), "utf8");
}

it("keeps the store's owner rule line in the entrypoint of a view", async () => {
  const root = await moved({ scannable: true });
  const committed = await entrypointAfterPlan(root);
  expect(committed).toContain(IN_STORE);
  await write(root, "AGENTS.md", committed);
  git(root, "add", "AGENTS.md");
  git(root, "commit", "--quiet", "-m", "docs: add the route block");
  git(root, "push", "--quiet", "origin", "main");
  const { viewRoot } = await sync(root);

  expect(await entrypointAfterPlan(viewRoot)).toBe(committed);
});

it.each([
  { entrypoint: "no entrypoint", claude: null, create: createKnowledgeMigrationPlan },
  {
    entrypoint: "CLAUDE.md alone",
    claude: "# Instructions\n\nKeep compatibility.\n",
    create: createKnowledgeInstructionBootstrapPlan,
  },
])(
  "writes the store's line into the AGENTS.md it makes for a checkout with $entrypoint",
  async ({ claude, create }) => {
    const root = await moved({ scannable: true });
    git(root, "rm", "--quiet", "AGENTS.md");
    if (claude !== null) await write(root, "CLAUDE.md", claude);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "docs: change the entrypoints");
    git(root, "push", "--quiet", "origin", "main");
    const { viewRoot } = await sync(root);
    const plan = await create({ repositoryRoot: viewRoot });
    const made = plan.operations.find(({ path }) => path === "AGENTS.md");
    expect(made !== undefined && "content" in made ? made.content : null).toContain(IN_STORE);
  },
);

const PROPOSED = "# Guide\n\nNew first line.\n";
const update = (path: string, text: string) => ({
  path,
  action: "update" as const,
  ownership: "managed_blocks" as const,
  expectedCurrentHash: sha256(GUIDE),
  desiredHash: sha256(text),
});
const plan = (...operations: object[]) =>
  ({ operations }) as unknown as Parameters<typeof declinedPlanPaths>[1];

it("names a plan's paths once an agent declined every change it makes for these bytes", async () => {
  const root = await moved();
  const { viewRoot } = await sync(root);
  await storeProposal(root, PROPOSED);
  const change = update("docs/guide.md", PROPOSED);
  expect(await declinedPlanPaths(viewRoot, plan(change))).toEqual([]);

  await withStore(root, async (store) => {
    const { proposals } = await inspectDocumentProposals(store, root);
    await declineDocumentProposal(store, {
      proposal: proposals.find(({ path }) => path === "docs/guide.md")!,
      sessionDigest: sha256("session"),
      reasonCode: "incorrect",
      now: new Date("2026-12-02T09:00:00.000Z"),
    });
  });
  const record = { ...change, path: BRIDGE };
  const kept = { ...change, path: "docs/kept.md", action: "unchanged" };
  expect(await declinedPlanPaths(viewRoot, plan(change, record, kept))).toEqual(["docs/guide.md"]);

  // Anything still to be proposed runs the plan: other text, another document, or a new one.
  const newText = update("docs/guide.md", "# Guide\n\nAnother first line.\n");
  const newBase = { ...change, expectedCurrentHash: sha256("committed since") };
  const otherPath = update("docs/other.md", PROPOSED);
  const created = { ...change, action: "create" };
  for (const operations of [[newText], [newBase], [change, otherPath], [created], [record], []])
    expect(await declinedPlanPaths(viewRoot, plan(...operations))).toEqual([]);
  // A checkout proposes nothing, so nothing of its own plans was declined.
  expect(await declinedPlanPaths(root, plan(change))).toEqual([]);
});

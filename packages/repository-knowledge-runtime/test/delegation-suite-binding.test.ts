// A delegation binds each verification suite by its content hash (ADR-0655). A suite edited after
// that is one nobody delegated, so the delegation refuses it, both in the checkout and in a store
// view, which reads the checkout's suite. Found in review of #2039: every test passed without the
// hash comparison.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { assertConvergenceDelegation, loadConvergenceDelegation } from "../src/delegation.js";
import { knowledgeStoreViewLocation } from "../src/knowledge-store-view-location.js";
import { checkoutFixture } from "./fixture.js";

type Fixture = Awaited<ReturnType<typeof checkoutFixture>>;
const SUITE_PATH = ".lervo/verifications/knowledge.fixture.yaml";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function delegatedRepository(): Promise<Fixture> {
  const f = await checkoutFixture(true);
  cleanups.push(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return f;
}

/** A registered store view of the checkout: its committed files and the delegation, no suite. */
async function storeView(f: Fixture): Promise<string> {
  const checkoutRoot = await realpath(f.root);
  const { viewRoot, registrationPath } = knowledgeStoreViewLocation(checkoutRoot);
  execFileSync("git", ["-C", checkoutRoot, "worktree", "add", "-q", "--detach", viewRoot]);
  const delegation = resolve(viewRoot, CONVERGENCE_DELEGATION_PATH);
  await mkdir(dirname(delegation), { recursive: true });
  await copyFile(resolve(checkoutRoot, CONVERGENCE_DELEGATION_PATH), delegation);
  await writeFile(
    registrationPath,
    JSON.stringify({
      schemaVersion: 1,
      checkoutRoot,
      viewRoot,
      baseCommit: null,
      baseDigest: null,
      baseProposals: {},
    }),
  );
  return viewRoot;
}

async function assertDelegated(repositoryRoot: string): Promise<void> {
  const loaded = await loadConvergenceDelegation(repositoryRoot);
  await assertConvergenceDelegation({
    repositoryRoot,
    projectId: "prj_convergence_runtime",
    expectedHash: loaded!.contentHash,
    provider: "claude",
  });
}

/** Changes one bound value and leaves the suite valid, so only its hash can refuse it. */
async function editSuite(f: Fixture): Promise<void> {
  const path = resolve(f.root, SUITE_PATH);
  const suite = JSON.parse(await readFile(path, "utf8")) as { commands: { timeoutMs: number }[] };
  suite.commands[0]!.timeoutMs *= 2;
  await writeFile(path, JSON.stringify(suite));
}

it.each([
  { where: "the checkout", rootOf: async (f: Fixture) => f.root },
  { where: "a store view of the checkout", rootOf: storeView },
])("refuses a bound suite edited after the delegation, in $where", async ({ rootOf }) => {
  const f = await delegatedRepository();
  const root = await rootOf(f);
  await expect(assertDelegated(root)).resolves.toBeUndefined();
  await editSuite(f);
  await expect(assertDelegated(root)).rejects.toMatchObject({
    code: "knowledge_authority_unavailable",
  });
});

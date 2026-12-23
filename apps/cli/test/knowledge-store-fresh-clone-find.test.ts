// A fresh clone of a repository whose knowledge moved to the store (ADR-0687) has no
// projection: `docs/knowledge/` is ignored and `.lervo/state/` is private, and the convergence view
// never writes the checkout. `lervo knowledge query` searches the clone's own documents at once
// (ADR-0902) and says the knowledge is not built; the prompt hook's bootstrap then rebuilds the
// ignored projection from the clone's own Markdown, as on any fresh clone
// (pli_4f24dcfe: what #922 rebuilt in the checkout, main keeps without porting it).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
} from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  runKnowledgeBootstrap,
  terminalKnowledgeBootstrapNotice,
} from "../src/knowledge-bootstrap.js";
import { runKnowledgeQuery } from "../src/knowledge-query-command.js";
import type { CliIo } from "../src/types.js";
import { FakeForge, git, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-fresh-clone-find-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const DOCUMENT = "docs/specs/payment-retries.md";

async function query(root: string, text: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    cwd: root,
    stdin: async () => "",
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  };
  const code = await runKnowledgeQuery([text, "--root", root], io);
  return { code, out: out.join(""), err: err.join("") };
}

/** A repository moved to the store with its cleanup merged on `origin/main`, and a fresh clone. */
async function freshCloneAtStoreAuthority(): Promise<string> {
  const origin = await storeRepository(roots, {
    "README.md": "# Payments\n",
    "AGENTS.md": "# Agents\n\nRead README.md.\n",
    [DOCUMENT]:
      "# Payment retries\n\nA failed payment is retried with exponential backoff, at most five times.\n",
  });
  // The fixture's placeholder lineage file is not a record the scanner reads; a real one is YAML.
  git(origin, "rm", "--quiet", ".lervo/knowledge/source-lineage/ab/lineage.json");
  // Lervo maintained the repository's knowledge before the move: its build is committed as usual.
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: origin, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  git(origin, "add", "-A");
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "chore: knowledge build");
  git(origin, "push", "--quiet", "origin", "HEAD:main");
  await (async () => {
    const storage = await openKnowledgeStoreStorage(origin);
    try {
      const context = {
        repositoryRoot: origin,
        evidenceRoot: origin,
        storage,
        forge: new FakeForge(),
        restoreReady: true,
        proposalOfferingReady: true,
      };
      const { plan } = await planKnowledgeStoreMigration(context, { record: true });
      await applyKnowledgeStoreMigration(context, { planId: plan.planId });
      git(origin, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
      git(origin, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
      git(origin, "push", "--quiet", "origin", "HEAD:main");
    } finally {
      await storage.close();
    }
  })();
  const clone = join(await mkdtemp(resolve(tmpdir(), "lervo-fresh-clone-")), "clone");
  roots.push(resolve(clone, ".."));
  git(resolve(clone, ".."), "clone", "--quiet", join(origin, "..", "remote.git"), clone);
  return clone;
}

it("finds documents on a fresh clone at store authority before and after the prompt hook's bootstrap", async () => {
  const clone = await freshCloneAtStoreAuthority();
  // The clone is at store authority, and holds neither projection.
  expect(await readFile(join(clone, ".lervo/knowledge/policy.yaml"), "utf8")).toContain(
    "authority: store",
  );
  const storage = await openKnowledgeStoreStorage(clone);
  try {
    expect(knowledgeStoreMigrationStatus(storage).authority).toBe("store");
  } finally {
    await storage.close();
  }
  await expect(readFile(join(clone, "docs/knowledge/index.md"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const before = await query(clone, "payment retries backoff");
  expect(before.code).toBe(0);
  expect(before.out).toContain(DOCUMENT);
  expect(before.out).toContain("lervo migrate knowledge");
  // The prompt hook sees no build and offers one; the build it starts is this bootstrap.
  expect(
    await terminalKnowledgeBootstrapNotice({
      root: clone,
      hookRuntime: undefined,
      now: new Date(),
    }),
  ).not.toBeNull();
  expect(await runKnowledgeBootstrap({ root: clone })).toMatchObject({ status: "built" });
  // Only ignored projections were written: the clone's tracked bytes are untouched.
  expect(git(clone, "status", "--porcelain")).toBe("");
  const after = await query(clone, "payment retries backoff");
  expect(after.code).toBe(0);
  expect(after.out).toContain(DOCUMENT);
  expect(after.out).not.toContain("lervo migrate knowledge");
  expect(
    await terminalKnowledgeBootstrapNotice({
      root: clone,
      hookRuntime: undefined,
      now: new Date(),
    }),
  ).toBeNull();
}, 180_000);

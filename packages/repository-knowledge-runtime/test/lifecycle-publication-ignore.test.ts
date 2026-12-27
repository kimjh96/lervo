import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type * as RepositoryKnowledge from "@lervo/repository-knowledge";
import type { KnowledgeLintIssue } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { cycleScopedConvergenceDiscovery, discoverConvergenceBaseline } from "../src/baseline.js";
import { convergenceDelegationPlanHash, type ConvergenceDelegation } from "../src/delegation.js";
import { verifyConvergenceLifecycle } from "../src/lifecycle-final.js";
import { nextLifecyclePlan } from "../src/lifecycle-next-plan.js";
import { prepareConvergenceLifecycle } from "../src/lifecycle-prefix.js";
import { convergenceRepositoryDigest } from "../src/source-fingerprint.js";
import { fixture } from "./fixture.js";
import { settleReviewedPlans } from "./settled-repository-fixture.js";
import { obligationInput, seamContext, workforceSeam } from "./stage-seam-fixture.js";

vi.mock(
  "../src/workforce.js",
  async () => (await import("./stage-seam-fixture.js")).workforceSeam.module,
);

const brokenPage = vi.hoisted(() => ({ issues: [] as KnowledgeLintIssue[] }));
vi.mock("@lervo/repository-knowledge", async (original) => {
  const actual = await original<typeof RepositoryKnowledge>();
  return {
    ...actual,
    lintRepositoryKnowledge: async (
      ...input: Parameters<typeof actual.lintRepositoryKnowledge>
    ) => {
      const result = await actual.lintRepositoryKnowledge(...input);
      if (brokenPage.issues.length === 0) return result;
      return { ...result, valid: false, issues: [...result.issues, ...brokenPage.issues] };
    },
  };
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const OWNER_RULES = "node_modules/\n";
const execute = promisify(execFile);
const fixtures: Fixture[] = [];
afterEach(async () => {
  workforceSeam.reset();
  brokenPage.issues = [];
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function git(root: string, ...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
  return (await execute("git", ["-C", root, ...identity, ...args])).stdout;
}

/** A repository whose routes and bridge are settled, so that only the pages are left to write. */
async function repository(publicationRoot: string, delegated?: string): Promise<Fixture> {
  const f = await fixture(true);
  fixtures.push(f);
  const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
  const policy = JSON.parse(await readFile(policyPath, "utf8")) as object;
  await writeFile(policyPath, JSON.stringify({ ...policy, publicationRoot }));
  let delegation = f.delegation!;
  if (delegated !== undefined) {
    const { review, ...plan } = delegation;
    const roots = [delegated, "AGENTS.md", "CLAUDE.md"];
    const next: Omit<ConvergenceDelegation, "review"> = {
      ...plan,
      canonicalRoots: roots,
      normalizationRoots: roots,
    };
    delegation = { ...next, review: { ...review, planHash: convergenceDelegationPlanHash(next) } };
    await writeFile(
      resolve(f.root, ".lervo/knowledge/convergence-delegation.json"),
      JSON.stringify(delegation),
    );
  }
  workforceSeam.delegation = delegation;
  await settleReviewedPlans(f.root, publicationRoot);
  await writeFile(resolve(f.root, ".gitignore"), OWNER_RULES);
  await git(f.root, "add", "-A");
  await git(f.root, "commit", "-m", "settle everything but the pages");
  return f;
}

let passes = 0;
/** One whole pass: the first stage, then the last stage until it has nothing left to write. */
async function pass(f: Fixture): Promise<void> {
  const context = seamContext(f.storage);
  passes += 1;
  const state = async () =>
    obligationInput(
      `kconv_publication_ignore_${passes}`,
      await discoverConvergenceBaseline(f.root, f.events, f.artifacts),
    );
  const prefix = await prepareConvergenceLifecycle(context, await state(), () => undefined);
  if ("recorded" in prefix) expect(prefix.recorded).toMatchObject({ failureCode: null });
  while ((await nextLifecyclePlan(context, await state())) !== null)
    expect(await verifyConvergenceLifecycle(context, await state(), () => undefined)).toMatchObject(
      {
        failureCode: null,
        nextStage: "lifecycle_verification",
      },
    );
}

const committedUnder = async (root: string, folder: string) =>
  (await git(root, "log", "--author=Lervo Knowledge", "--name-only", "--format=", "--", folder))
    .split("\n")
    .filter((path) => path.length > 0);

// ADR-0927: the policy may put the pages anywhere, also among the owner's documents.
it.each([
  ["docs/knowledge", undefined],
  ["./docs/knowledge/", undefined],
  ["generated/kb", undefined],
  ["docs", undefined],
  ["docs", "docs"],
])("writes the pages of %s (delegated: %s) without committing them", async (folder, delegated) => {
  const f = await repository(folder, delegated);
  await pass(f);

  expect(await readFile(resolve(f.root, folder, "index.md"), "utf8")).toContain("lervo:generated");
  expect(await readFile(resolve(f.root, ".gitignore"), "utf8")).toBe(OWNER_RULES);
  expect(await committedUnder(f.root, folder)).toEqual([]);
  expect(await git(f.root, "status", "--porcelain", "-uall", "--", folder)).toBe("");

  await writeFile(resolve(f.root, folder, "owner-note.md"), "# A person's note\n");
  expect(await git(f.root, "status", "--porcelain", "-uall")).toContain("owner-note.md");
});

it("commits nothing again after the owner removes the ignore file", async () => {
  const f = await repository("docs/knowledge");
  await pass(f);
  const head = await git(f.root, "rev-parse", "HEAD");
  await rm(resolve(f.root, "docs/knowledge/.gitignore"));

  await pass(f);
  expect(await git(f.root, "rev-parse", "HEAD")).toBe(head);
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("");
});

it("finishes a pass that was killed after it wrote the ignore file", async () => {
  const f = await repository("docs/knowledge");
  const plan = await nextLifecyclePlan(
    seamContext(f.storage),
    obligationInput(
      "kconv_publication_ignore_killed",
      await discoverConvergenceBaseline(f.root, f.events, f.artifacts),
    ),
  );
  // Files are put in place in path order, so the ignore file is there before any page is.
  const written = plan!.operations.find(({ path }) => path === "docs/knowledge/.gitignore")!;
  await mkdir(resolve(f.root, "docs/knowledge"), { recursive: true });
  await writeFile(resolve(f.root, written.path), written.content!);
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("");

  await pass(f);
  expect(await readFile(resolve(f.root, "docs/knowledge/index.md"), "utf8")).toContain(
    "lervo:generated",
  );
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("");
});

it("wakes a cycle for a page a person replaced, whose discovery shows it to Git", async () => {
  const f = await repository("docs/knowledge");
  await pass(f);
  const settled = await convergenceRepositoryDigest(f.root);
  await writeFile(resolve(f.root, "docs/knowledge/index.md"), "# My own index\n");
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("");
  const woken = await convergenceRepositoryDigest(f.root);
  expect(woken).not.toBe(settled);

  // The page still blocks the plan, so the discovery stops as before; it shows the page first.
  const discover = () => cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
  await expect(discover()).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("?? docs/knowledge/index.md\n");
  const shown = await convergenceRepositoryDigest(f.root);
  await expect(discover()).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
  expect(await convergenceRepositoryDigest(f.root)).toBe(shown);
});

// ADR-1014: the repository committed its pages, so a clone has them and no record of them.
it("finishes a pass over committed pages that no record names", async () => {
  const f = await repository("docs/knowledge");
  await pass(f);
  await git(f.root, "add", "-f", "docs/knowledge/index.md");
  await git(f.root, "commit", "-m", "commit the index page");
  await rm(resolve(f.root, ".lervo/state/knowledge"), { recursive: true });

  await pass(f);
  expect(await git(f.root, "status", "--porcelain", "-uall")).toBe("");
});

it("names the finding that stops the last stage, and rolls the pages back", async () => {
  const f = await repository("docs/knowledge");
  brokenPage.issues = [
    {
      code: "publication_path_conflict",
      severity: "error",
      path: "docs/knowledge/index.md",
      message: "Two concepts publish one path.",
    },
  ];
  await expect(pass(f)).rejects.toMatchObject({
    code: "knowledge_lint_failed",
    findings: [{ code: "publication_path_conflict", path: "docs/knowledge/index.md" }],
  });
  await expect(readFile(resolve(f.root, "docs/knowledge/index.md"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { ConvergenceOwnership } from "../src/convergence-owner.js";
import {
  DEFAULT_KNOWLEDGE_SUITE_CONTENT,
  DEFAULT_KNOWLEDGE_SUITE_ID,
  DEFAULT_KNOWLEDGE_SUITE_PATH,
} from "../src/default-knowledge-suite.js";
import { loadConvergenceDelegation } from "../src/delegation.js";
import { reboundConvergenceDelegation } from "../src/delegation-rebinding.js";
import { suiteDeletionCommit } from "../src/suite-deletion.js";
import { checkoutFixture } from "./fixture.js";

// ADR-0758: argo's delegation bound `repository.docs`, which a merged commit deleted with the last
// file in `.lervo/verifications`; every continuity cycle then failed on the missing suite.

const execute = promisify(execFile);
type Fixture = Awaited<ReturnType<typeof checkoutFixture>>;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function owned(): Promise<Fixture> {
  const f = await checkoutFixture(true);
  cleanups.push(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  expect(
    await new ConvergenceOwnership({ storage: f.storage, provider: "claude" }).observe(),
  ).toMatchObject({ role: "owner" });
  return f;
}

async function git(root: string, ...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
  return (await execute("git", ["-C", root, ...identity, ...args])).stdout.trim();
}

const SUITES = ".lervo/verifications";
const BOUND = "knowledge.fixture";

/** Commits the bound suite, then deletes it, and its directory with it, as the owner's merge did. */
async function commitThenDelete(f: Fixture): Promise<string> {
  await git(f.root, "add", "--", SUITES);
  await git(f.root, "commit", "-q", "-m", "add the suite");
  await git(f.root, "rm", "-r", "-q", "--", SUITES);
  await git(f.root, "commit", "-q", "-m", "drop the suite");
  return git(f.root, "rev-parse", "HEAD");
}

/**
 * Both branches change the bound suite, and the merge resolves the conflict by removing it, so
 * only the merge commit deletes the file: no commit on either parent does.
 */
async function deleteInMerge(f: Fixture): Promise<string> {
  const suite = `${SUITES}/${BOUND}.yaml`;
  await git(f.root, "add", "--", SUITES);
  await git(f.root, "commit", "-q", "-m", "add the suite");
  const base = await git(f.root, "rev-parse", "--abbrev-ref", "HEAD");
  await git(f.root, "switch", "-q", "-c", "side");
  await writeFile(
    resolve(f.root, suite),
    `${await readFile(resolve(f.root, suite), "utf8")}# side\n`,
  );
  await git(f.root, "commit", "-q", "-am", "side changes the suite");
  await git(f.root, "switch", "-q", base);
  await writeFile(
    resolve(f.root, suite),
    `${await readFile(resolve(f.root, suite), "utf8")}# main\n`,
  );
  await git(f.root, "commit", "-q", "-am", "main changes the suite");
  await expect(git(f.root, "merge", "-q", "side")).rejects.toThrow();
  await git(f.root, "rm", "-q", "--", suite);
  await git(f.root, "commit", "-q", "--no-edit");
  const merge = await git(f.root, "rev-parse", "HEAD");
  expect(await git(f.root, "rev-list", "--parents", "-n", "1", merge)).toMatch(/^\S+ \S+ \S+$/u);
  // Plain `git log` shows no diff for a merge, so it finds no deletion here.
  expect(
    await git(f.root, "log", "-1", "--format=%H", "--diff-filter=D", "HEAD", "--", suite),
  ).toBe("");
  return merge;
}

/** An owner suite added after the deletion. */
async function ownerSuite(f: Fixture, id: string): Promise<void> {
  await mkdir(resolve(f.root, SUITES), { recursive: true });
  await writeFile(
    resolve(f.root, SUITES, `${id}.yaml`),
    DEFAULT_KNOWLEDGE_SUITE_CONTENT.replace(DEFAULT_KNOWLEDGE_SUITE_ID, id),
  );
}

function reconcile(f: Fixture) {
  return new ConvergenceContinuity({
    providerAdmission: async () => null,
    storage: f.storage,
    policyPath: resolve(f.directory, "user-state", "knowledge-continuity-policy.json"),
    hostLabel: "mac",
  }).reconcile({ force: true });
}

async function boundSuites(f: Fixture): Promise<string[]> {
  return (await loadConvergenceDelegation(f.root))!.delegation.verification.map(
    (suite) => suite.suiteId,
  );
}

describe("a delegation bound to an owner suite a commit deleted (ADR-0758)", () => {
  it("installs Lervo's default and rebinds to it when no suite remains, so continuity stops failing", async () => {
    const f = await owned();
    const before = (await loadConvergenceDelegation(f.root))!.delegation;
    const deletion = await commitThenDelete(f);
    expect(await suiteDeletionCommit(f.root, BOUND)).toBe(deletion);

    const state = await reconcile(f);
    expect(state).toMatchObject({
      lastContinuation: { action: "rebound", source: "binding_refresh" },
      continuationFailure: null,
    });
    const after = (await loadConvergenceDelegation(f.root))!.delegation;
    expect(after.verification.map((suite) => suite.suiteId)).toEqual([DEFAULT_KNOWLEDGE_SUITE_ID]);
    expect(await readFile(resolve(f.root, DEFAULT_KNOWLEDGE_SUITE_PATH), "utf8")).toBe(
      DEFAULT_KNOWLEDGE_SUITE_CONTENT,
    );
    // Only the deleted suite changed: roles, roots, expiry, and reviewer stay as they were.
    expect(after.roles).toEqual(before.roles);
    expect(after.canonicalRoots).toEqual(before.canonicalRoots);
    expect(after.expiresAt).toBe(before.expiresAt);
    expect(after.review.reviewerAgentId).toBe(before.review.reviewerAgentId);
    // Nothing drifts any more, so the next cycle is quiet.
    expect(await reconcile(f)).toMatchObject({ continuationFailure: null });
    expect(await boundSuites(f)).toEqual([DEFAULT_KNOWLEDGE_SUITE_ID]);
  });

  it("counts a merge that resolved a conflict by removing the suite as its deletion", async () => {
    const f = await owned();
    const merge = await deleteInMerge(f);
    expect(await suiteDeletionCommit(f.root, BOUND)).toBe(merge);
    expect(await reconcile(f)).toMatchObject({
      lastContinuation: { action: "rebound", source: "binding_refresh" },
      continuationFailure: null,
    });
    expect(await boundSuites(f)).toEqual([DEFAULT_KNOWLEDGE_SUITE_ID]);
  });

  it("rebinds to the owner suite seeding selects now, before Lervo's default", async () => {
    const f = await owned();
    await commitThenDelete(f);
    await ownerSuite(f, "repository.default.v2");
    const current = (await loadConvergenceDelegation(f.root))!.delegation;
    const rebound = await reboundConvergenceDelegation({
      storage: f.storage,
      current,
      now: new Date(),
    });
    expect(rebound?.delegation.verification.map((suite) => suite.suiteId)).toEqual([
      "repository.default.v2",
    ]);
    await expect(readFile(resolve(f.root, DEFAULT_KNOWLEDGE_SUITE_PATH))).rejects.toThrow();
  });

  it("leaves the choice among several unnamed owner suites to the owner, as a seed does", async () => {
    const f = await owned();
    await commitThenDelete(f);
    for (const id of ["project.unit", "project.lint"]) await ownerSuite(f, id);
    expect(await reconcile(f)).toMatchObject({
      continuationFailure: { code: "convergence_seed_verification_ambiguous" },
    });
    expect(await boundSuites(f)).toEqual([BOUND]);
    await expect(readFile(resolve(f.root, DEFAULT_KNOWLEDGE_SUITE_PATH))).rejects.toThrow();
  });

  it("keeps a suite this checkout only lacks, and names it missing rather than an unsafe layout", async () => {
    const f = await owned();
    // Never committed: the file is gone, but no commit says the owner removed it (ADR-0477).
    await rm(resolve(f.root, SUITES), { recursive: true });
    expect(await suiteDeletionCommit(f.root, BOUND)).toBeNull();
    expect(await reconcile(f)).toMatchObject({
      continuationFailure: { code: "verification_suite_not_found" },
    });
    expect(await boundSuites(f)).toEqual([BOUND]);

    // Committed and still in HEAD, only removed from the working tree: not a deletion either.
    const g = await owned();
    await git(g.root, "add", "--", SUITES);
    await git(g.root, "commit", "-q", "-m", "add the suite");
    await rm(resolve(g.root, SUITES, `${BOUND}.yaml`));
    expect(await suiteDeletionCommit(g.root, BOUND)).toBeNull();
    expect(await reconcile(g)).toMatchObject({
      continuationFailure: { code: "verification_suite_not_found" },
    });
    expect(await boundSuites(g)).toEqual([BOUND]);
  });
});

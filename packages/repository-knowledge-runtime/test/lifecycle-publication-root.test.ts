import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { listAgents } from "@lervo/agent-workforce";
import { afterEach, expect, it } from "vitest";

import { convergenceManagedKnowledgeRoots } from "../src/managed-knowledge-scope.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";
import { settleReviewedPlans } from "./settled-repository-fixture.js";

const MAXIMUM_CYCLES = 12;
const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// ADR-0927: the real assignment, claim and commit path, with a publication root that is neither
// managed nor delegated.
it.each(["generated/kb", "./docs/knowledge/"])(
  "writes the pages of %s, a publication root outside the delegation",
  { timeout: 180_000 },
  async (publicationRoot) => {
    const f = await fixture(true);
    fixtures.push(f);
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8")) as object;
    await writeFile(policyPath, JSON.stringify({ ...policy, publicationRoot }));
    // No reviewed plan is left, so the writer of the pages is the first writer hired here.
    await settleReviewedPlans(f.root, publicationRoot);
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
    await execute("git", ["-C", f.root, "add", "-A"]);
    await execute("git", ["-C", f.root, ...identity, "commit", "-m", "choose the root"]);

    const page = () =>
      readFile(resolve(f.root, publicationRoot, "index.md"), "utf8").catch(() => null);
    expect(await page()).toBeNull();
    for (let cycle = 0; cycle < MAXIMUM_CYCLES && (await page()) === null; cycle++)
      await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "publication-root",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
      });

    expect(await page()).toContain("lervo:generated");
    const tracked = await execute("git", ["-C", f.root, "ls-files", publicationRoot]);
    expect(tracked.stdout).toBe("");
    // Writing there gave no agent the folder as its own: the plan's files were the whole grant.
    expect(convergenceManagedKnowledgeRoots).not.toContain(publicationRoot);
    const holders = (await listAgents(f.root)).filter(({ responsibilityPaths }) =>
      responsibilityPaths.includes(publicationRoot),
    );
    expect(holders).toEqual([]);
  },
);

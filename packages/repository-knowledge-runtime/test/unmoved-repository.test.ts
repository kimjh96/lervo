import { execFileSync } from "node:child_process";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
} from "../src/knowledge-store-view-location.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

it(
  "leaves a repository that has not moved to the store as it is, with no model call (ADR-0708)",
  { timeout: 120_000 },
  async () => {
    const f = await freshnessFixture();
    fixtures.push(f);
    // The fixture's root stops being a view, so it is a repository that has not moved.
    const { checkoutRoot } = (await knowledgeStoreViewOf(f.root))!;
    await rm(knowledgeStoreViewLocation(await realpath(checkoutRoot)).registrationPath);
    const body = "\n## Decision\n\n" + "The decision holds on every host.\n".repeat(6);
    await mkdir(resolve(f.root, "docs/specs/decisions"), { recursive: true });
    await writeFile(
      resolve(f.root, "docs/specs/decisions/0001-base.md"),
      `# ADR-0001: Base\n\nStatus: \`accepted\`\n${body}`,
    );
    // A missing back link, which the back-link step would write.
    await writeFile(
      resolve(f.root, "docs/specs/decisions/0002-amend.md"),
      `# ADR-0002: Amend\n\nStatus: \`accepted\`\nAmends: [ADR-0001](0001-base.md)\n${body}`,
    );
    // An older repository that still tracks its delegation.
    git(f.root, "add", "--force", CONVERGENCE_DELEGATION_PATH);
    const head = await f.commit("docs: decisions");

    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
    });

    expect(result).toMatchObject({
      backLinks: { status: "unavailable", code: "knowledge_store_migration_pending" },
    });
    expect(git(f.root, "rev-parse", "HEAD")).toBe(head);
    expect(git(f.root, "status", "--porcelain")).toBe("");
    expect(git(f.root, "ls-files", CONVERGENCE_DELEGATION_PATH)).toBe(CONVERGENCE_DELEGATION_PATH);
    expect(await f.providerCalls()).toEqual([]);
  },
);

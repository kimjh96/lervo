import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { documentsUnjudgedForTheirNames } from "../src/document-freshness-unjudged-names.js";
import { defaultRepositoryKnowledgePolicy } from "../src/index.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-unjudged-names-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);

it("names the committed living documents whose text may not be sent for their names", async () => {
  const paths = [
    "docs/roadmap/token-usage.md",
    "docs/api-credentials.md",
    "docs/tokens/usage.md",
    "docs/decisions/0001-rotate-every-token.md",
    "docs/evidence/token-audit.md",
    "private/secret-plan.md",
    "src/token.ts",
    "docs/specs/security.md",
    "docs/logs/format.md",
    ".agents/rules/testing.md",
    "docs/specs/runtime.md",
  ];
  for (const path of paths) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), "# Text\n");
  }
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=A", "-c", "user.email=a@example.com", "commit", "-q", "-m", "change");
  await writeFile(resolve(root, "docs/token-draft.md"), "# Not committed\n");
  const policy = {
    ...defaultRepositoryKnowledgePolicy,
    exclude: [...defaultRepositoryKnowledgePolicy.exclude, "private/**"],
  };
  expect(await documentsUnjudgedForTheirNames(root, policy)).toEqual({
    status: "read",
    paths: [
      ".agents/rules/testing.md",
      "docs/api-credentials.md",
      "docs/logs/format.md",
      "docs/roadmap/token-usage.md",
      "docs/specs/security.md",
    ],
  });
});

it("says that the list is unknown when Git cannot give it", async () => {
  expect(await documentsUnjudgedForTheirNames(root, defaultRepositoryKnowledgePolicy)).toEqual({
    status: "unavailable",
    reasonCode: "freshness_unjudged_names_unreadable",
    detail: expect.stringMatching(/not a git repository/iu),
  });
});

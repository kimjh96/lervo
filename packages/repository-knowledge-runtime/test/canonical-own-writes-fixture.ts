import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect } from "vitest";
import { sha256 } from "@lervo/repository-knowledge";

import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { fixture } from "./fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;

export const AHEAD = "docs/specs/b-ahead.md";
export const JUDGED = "docs/specs/a-judged.md";
export const GUIDE = "packages/tool/README.md";
export const MANIFEST = "packages/tool/release-artifact-manifest.json";

/** The canonical document each source's approved draft adds one line to. */
const DRAFT_TARGETS = {
  // A document whose own assessment is still to come.
  [JUDGED]: AHEAD,
  // A package guide that a later release manifest is compared with.
  "docs/specs/c-guide.md": GUIDE,
  // A document that was already assessed.
  "docs/specs/d-late.md": JUDGED,
};

/**
 * One source per workset, so each draft lands between two assessments of one obligation. The
 * fixture joins `fixtures` at once, so the caller removes it even when the setup fails.
 */
export async function ownWritesFixture(fixtures: Fixture[]) {
  const f = await fixture(true);
  fixtures.push(f);
  await mkdir(resolve(f.root, "packages/tool"), { recursive: true });
  const guide = "# Tool\n\nThe tool runs locally.\n";
  const contents: Record<string, string> = {
    [AHEAD]: "# Ahead\n\nThe ahead contract stays local.\n",
    [GUIDE]: guide,
    [MANIFEST]: JSON.stringify({
      archive: { files: [{ path: "README.md", size: guide.length, sha256: sha256(guide) }] },
    }),
  };
  for (const [source, target] of Object.entries(DRAFT_TARGETS))
    contents[source] =
      `# ${source}\n\nThis contract stays local. See [target](/${target}).\n`.replace(
        `/${target}`,
        target.startsWith("docs/specs/") ? target.slice("docs/specs/".length) : `../../${target}`,
      );
  for (const [path, content] of Object.entries(contents))
    await writeFile(resolve(f.root, path), content);
  const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.normalization.exclude.push(GUIDE);
  await writeFile(policyPath, JSON.stringify(policy));
  const { review, ...previous } = f.delegation!;
  const plan = {
    ...previous,
    canonicalRoots: [...previous.canonicalRoots, "packages/tool"],
    resourceCeilings: { ...previous.resourceCeilings, maximumDocuments: 1 },
  };
  await writeFile(
    resolve(f.root, ".lervo/knowledge/convergence-delegation.json"),
    JSON.stringify({
      ...plan,
      review: { ...review, planHash: convergenceDelegationPlanHash(plan) },
    }),
  );
  // The documents stay changes to assess here, while the integration branch already holds them: a
  // draft integrates only over a target with the same bytes on that branch.
  const git = (...args: string[]) =>
    execFileSync("git", [
      ...["-C", f.root, "-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"],
      ...args,
    ])
      .toString("utf8")
      .trim();
  git("add", ".");
  const commit = git("commit-tree", git("write-tree"), "-p", "HEAD", "-m", "documents");
  git("branch", "-f", "knowledge-integration", commit);
  git("reset", "-q");
  const script = await readFile(f.executable, "utf8");
  const marker = "if(request.task==='independent_canonical_review')response=";
  expect(script).toContain(marker);
  await writeFile(
    f.executable,
    script.replace(
      marker,
      `if(request.task==='canonical_baseline_assessment'){const targets=${JSON.stringify(DRAFT_TARGETS)};for(const source of data.sources){const target=[...data.context,...data.sources].find(document=>document.path===targets[source.path]);if(!target)continue;response.decisions.find(item=>item.source===source.source).disposition='candidate';response.drafts.push({path:target.path,content:target.content+'\\nWritten for '+source.path+'.\\n'});}}\n${marker}`,
    ),
  );
  return { f, contents };
}

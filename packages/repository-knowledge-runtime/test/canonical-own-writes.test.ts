import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sha256 } from "@lervo/repository-knowledge";

import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import { providerRequests, rejectWhen, settleParking } from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const AHEAD = "docs/specs/b-ahead.md";
const JUDGED = "docs/specs/a-judged.md";
const GUIDE = "packages/tool/README.md";
const MANIFEST = "packages/tool/release-artifact-manifest.json";

/** The canonical document each source's approved draft adds one line to. */
const DRAFT_TARGETS = {
  // A document whose own assessment is still to come.
  [JUDGED]: AHEAD,
  // A package guide that a later release manifest is compared with.
  "docs/specs/c-guide.md": GUIDE,
  // A document that was already assessed.
  "docs/specs/d-late.md": JUDGED,
};

/** One source per workset, so each draft lands between two assessments of one obligation. */
async function ownWritesFixture() {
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

/** The bytes each source was assessed with, in call order. */
async function assessed(f: Awaited<ReturnType<typeof fixture>>, path: string) {
  return (await providerRequests(f))
    .filter((request) => request.task === "canonical_baseline_assessment")
    .flatMap(
      (request) => request.untrustedSourceData!.sources as { path: string; content: string }[],
    )
    .filter((source) => source.path === path)
    .map((source) => source.content);
}

it(
  "assesses a document its own integration rewrote with the present bytes and reaches currency",
  { timeout: 300_000 },
  async () => {
    const { f, contents } = await ownWritesFixture();
    expect(await settleParking(f, 48)).toMatchObject({
      status: "processed",
      convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
    });
    expect(await assessed(f, AHEAD)).toEqual([`${contents[AHEAD]}\nWritten for ${JUDGED}.\n`]);
    // A document judged before its own later rewrite is not judged again.
    expect(await assessed(f, JUDGED)).toEqual([contents[JUDGED]]);
    expect(await readFile(resolve(f.root, JUDGED), "utf8")).toContain("Written for");
    const manifestFacts = (await providerRequests(f))
      .filter((request) => request.task === "canonical_baseline_assessment")
      .flatMap(
        (request) =>
          request.untrustedSourceData!.sourceFacts as {
            path: string;
            archivedReadme?: { content: string; matchesManifest: boolean };
          }[],
      )
      .filter((fact) => fact.path === MANIFEST);
    expect(manifestFacts.map((fact) => fact.archivedReadme)).toEqual([
      expect.objectContaining({
        content: await readFile(resolve(f.root, GUIDE), "utf8"),
        matchesManifest: false,
      }),
    ]);
  },
);

it(
  "parks a document its own integration rewrote by the bytes that were rejected",
  { timeout: 300_000 },
  async () => {
    const { f } = await ownWritesFixture();
    await rejectWhen(
      f,
      `item.sourcePath===${JSON.stringify(JUDGED)}`,
      `data.sources.some(source=>source.path===${JSON.stringify(AHEAD)})`,
    );
    expect(await settleParking(f, 64)).toMatchObject({
      status: "processed",
      convergence: { state: "attention_required", reason: "knowledge_sources_parked" },
    });
    expect(
      (await inspectAutonomousKnowledgeStatus(f.storage)).parked?.sources.map(({ stage, path }) => [
        stage,
        path,
      ]),
    ).toEqual([
      ["canonical", AHEAD],
      ["normalization", JUDGED],
    ]);
  },
);

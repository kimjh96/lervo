import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  listKnowledgeArtifactPaths,
  queryRepositoryKnowledge,
  scanConfiguredRepositoryKnowledge,
  sha256,
  shardedKnowledgeArtifactPath,
  structuralConceptDirectory,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A migrated repository whose README concept carries one reviewed claim. The claim's statement
 * holds a word no document holds, and its evidence is a section of notes.md, a file the README
 * concept does not cite itself.
 */
async function repositoryWithClaim() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-entry-terms-"));
  roots.push(root);
  await writeFile(resolve(root, "README.md"), "# Runtime\n\nLocal execution is supported.\n");
  await writeFile(resolve(root, "notes.md"), "# Notes\n\nExecution stays local.\n");
  await mkdir(resolve(root, "docs"), { recursive: true });
  await writeFile(
    resolve(root, "docs/zephyr-handbook.md"),
    "# Operations\n\nSteps for operators.\n",
  );
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledgefixture" }));
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date(),
    () => undefined,
  );
  const { scan } = await scanConfiguredRepositoryKnowledge(root);
  const evidence = scan.units.find(
    (unit) => unit.path === "notes.md" && unit.unitKind === "markdown_section",
  );
  const conceptPaths = await listKnowledgeArtifactPaths({
    root,
    directory: structuralConceptDirectory,
    extension: "yaml",
    maximumFiles: 20_000,
  });
  const concepts = await Promise.all(
    conceptPaths.map(
      async (path) =>
        parse(await readFile(resolve(root, path), "utf8")) as { conceptId: string; path: string },
    ),
  );
  const readme = concepts.find((concept) => concept.path === "README.md");
  if (evidence === undefined || readme === undefined) throw new Error("fixture incomplete");
  const claimId = "claim_aaaaaaaaaaaaaaaaaaaaaaaa";
  const statement = "Quokka hosts run the runtime locally.";
  const claimPath = shardedKnowledgeArtifactPath(".lervo/knowledge/claims", claimId, "yaml");
  await mkdir(resolve(root, claimPath, ".."), { recursive: true });
  await writeFile(
    resolve(root, claimPath),
    stringify(
      {
        schemaVersion: 1,
        claimId,
        conceptId: readme.conceptId,
        statement,
        statementDigest: sha256(statement),
        evidenceUnitVersionIds: [evidence.unitVersionId],
        evidenceUnitIds: [evidence.unitId],
        assurance: "human_reviewed",
        freshness: "current",
        reviewId: "review_fixture",
      },
      { lineWidth: 0, sortMapEntries: true },
    ),
  );
  return { root, readmeConceptId: readme.conceptId };
}

describe("prepared knowledge entries", () => {
  it("matches a word only a linked claim states, as a body term", async () => {
    const { root, readmeConceptId } = await repositoryWithClaim();

    const result = await queryRepositoryKnowledge({ repositoryRoot: root, query: "quokka" });

    expect(result.hits.map((hit) => [hit.conceptId, hit.score, hit.matchedTerms])).toEqual([
      [readmeConceptId, 1, ["quokka"]],
    ]);
  });

  it("matches a word only the path holds, as a path term", async () => {
    const { root } = await repositoryWithClaim();

    const result = await queryRepositoryKnowledge({ repositoryRoot: root, query: "zephyr" });

    // The generated documentation index names the handbook's path in its body, so it matches too.
    const handbook = result.hits.find((hit) => hit.path === "docs/zephyr-handbook.md");
    expect([handbook?.score, handbook?.matchedTerms]).toEqual([4, ["zephyr"]]);
  });

  it("takes a concept's freshness from impact when only its claim's evidence changed", async () => {
    const { root, readmeConceptId } = await repositoryWithClaim();
    const runtime = async () =>
      (await queryRepositoryKnowledge({ repositoryRoot: root, query: "runtime" })).hits.find(
        (hit) => hit.conceptId === readmeConceptId,
      );
    expect(await runtime()).toMatchObject({ freshness: "current" });

    await writeFile(resolve(root, "notes.md"), "# Notes\n\nExecution moved elsewhere.\n");

    expect(await runtime()).toMatchObject({ assurance: "human_reviewed", freshness: "stale" });
  });
});

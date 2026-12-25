import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { MAX_CONTEXT_SOURCE_BYTES, type InstructionSource } from "@lervo/context";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { sha256, type KnowledgeQueryHit } from "@lervo/repository-knowledge";
import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS, type ContextQualityRequest } from "@lervo/schemas";
import { SEARCH_MAX_SOURCES } from "@lervo/search";
import { afterEach, describe, expect, it, vi } from "vitest";

import { selectEvidenceCandidates } from "../src/evidence-omission.js";
import { prepareRepositoryQualityContext } from "../src/repository-quality-context.js";
import * as evidencePreparation from "../src/repository-quality-evidence.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function hit(path: string, byteCount = 10): KnowledgeQueryHit {
  return {
    conceptId: path,
    title: path,
    path,
    ownership: "user",
    assurance: "unreviewed",
    freshness: "current",
    contentHash: `sha256:${"a".repeat(64)}`,
    byteCount,
    score: 1,
    matchedTerms: [],
  };
}

function instruction(path: string): InstructionSource {
  const content = `Rule of ${path}.\n`;
  return {
    path,
    content,
    contentHash: sha256(Buffer.from(content)),
    applicability: "applicable",
  } as InstructionSource;
}

async function prepare(input: {
  documents: Record<string, string>;
  evidenceMaximumBytes: number;
  instructionMaximumBytes?: number;
  instructions?: InstructionSource[];
}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-evidence-omission-"));
  roots.push(root);
  const candidates = [];
  for (const [path, content] of Object.entries(input.documents)) {
    await writeFile(resolve(root, path), content);
    candidates.push({ path, contentHash: sha256(Buffer.from(content)) });
  }
  const { passages, omittedPassages } = await evidencePreparation.prepareRepositoryQualityEvidence({
    root,
    request: {
      task: {},
      projectedQueries: ["cancellation"],
      scopeDigest: "scope",
      sourceSnapshotId: "snapshot",
    } as unknown as ContextQualityRequest,
    instructions: input.instructions ?? [],
    candidates,
    instructionMaximumBytes: input.instructionMaximumBytes ?? 0,
    evidenceMaximumBytes: input.evidenceMaximumBytes,
    retrieval: "completed",
  });
  return { passages: passages.map(({ path }) => path), omittedPassages };
}

const README = "# Runtime\nCancellation.\n";

async function prepareReadme(contentHash: string) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-evidence-omission-"));
  roots.push(root);
  await writeFile(resolve(root, "README.md"), README);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_evidenceomission" }));
  return prepareRepositoryQualityContext({
    repositoryRoot: root,
    origin: "terminal",
    task: {
      intent: "cancellation",
      continuation: "",
      targetPaths: [],
      artifactKinds: [],
      requestedActions: [],
      conversationLocale: null,
      publicationLocale: null,
      retrievalLanguages: ["en"],
    },
    instructionMaximumBytes: 4096,
    evidenceMaximumBytes: 512,
    retrieval: "completed",
    candidates: [{ path: "README.md", contentHash }],
    sourceSnapshotId: "snapshot_test",
    retrievalBuildId: "lexical_test_v1",
  });
}

describe("documents left without exact text", () => {
  it("reads every hit within the source bound and names a larger one", () => {
    const { candidates, omitted } = selectEvidenceCandidates([
      hit("log.md", MAX_CONTEXT_SOURCE_BYTES + 1),
      hit("exact.md", MAX_CONTEXT_SOURCE_BYTES),
      ...["2.md", "3.md", "4.md", "5.md", "6.md"].map((path) => hit(path)),
    ]);
    expect(candidates.map(({ path }) => path)).toEqual([
      "exact.md",
      "2.md",
      "3.md",
      "4.md",
      "5.md",
      "6.md",
    ]);
    expect(omitted).toEqual([
      {
        path: "log.md",
        reason: "evidence_source_too_large",
        bytes: MAX_CONTEXT_SOURCE_BYTES + 1,
        maximumBytes: MAX_CONTEXT_SOURCE_BYTES,
      },
    ]);
  });

  it("names what a better passage left too few bytes for, and one with no matching passage", async () => {
    const first = `cancellation cancellation ${"x".repeat(300)}`;
    const second = `cancellation ${"y".repeat(600)}`;
    const result = await prepare({
      documents: { "1.md": first, "2.md": second, "3.md": "other text\n" },
      evidenceMaximumBytes: 400,
    });
    expect(result).toEqual({
      passages: ["1.md"],
      omittedPassages: [
        {
          path: "2.md",
          reason: "evidence_over_budget",
          bytes: Buffer.byteLength(`2.md\n| ${second}\n`),
          maximumBytes: 400 - Buffer.byteLength(`1.md\n| ${first}\n`),
        },
        { path: "3.md", reason: "evidence_rank_limit" },
      ],
    });
  });

  it("counts the headings a passage is shown under", async () => {
    const heading = "long heading ".repeat(20).trim();
    const documents = { "1.md": `# ${heading}\n\ncancellation\n` };
    const shown = Buffer.byteLength(`1.md › ${heading}\n| cancellation\n`);
    expect((await prepare({ documents, evidenceMaximumBytes: shown })).passages).toEqual(["1.md"]);
    expect(await prepare({ documents, evidenceMaximumBytes: shown - 1 })).toEqual({
      passages: [],
      omittedPassages: [
        { path: "1.md", reason: "evidence_over_budget", bytes: shown, maximumBytes: shown - 1 },
      ],
    });
  });

  it("names a document one search had no room to rank, not as one that matches less", async () => {
    const blocks = (count: number) => "cancellation\n\n".repeat(count);
    const { passages, omittedPassages } = await prepare({
      documents: { "1.md": blocks(SEARCH_MAX_SOURCES), "2.md": blocks(1) },
      evidenceMaximumBytes: 400,
    });
    expect(new Set(passages)).toEqual(new Set(["1.md"]));
    expect(omittedPassages).toEqual([{ path: "2.md", reason: "evidence_not_ranked" }]);
  });

  it("names a document that is already an instruction source", async () => {
    expect(
      await prepare({
        documents: { "AGENTS.md": "cancellation\n", "1.md": "cancellation\n" },
        evidenceMaximumBytes: 400,
        instructions: [instruction("AGENTS.md")],
      }),
    ).toEqual({
      passages: ["1.md"],
      omittedPassages: [{ path: "AGENTS.md", reason: "evidence_instruction_source" }],
    });
  });

  it("names every document after instructions fill the observation", async () => {
    expect(
      await prepare({
        documents: { "1.md": "cancellation\n", "2.md": "cancellation\n" },
        evidenceMaximumBytes: 400,
        instructions: Array.from({ length: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS }, (_, index) =>
          instruction(`rules/${index}.md`),
        ),
      }),
    ).toEqual({
      passages: [],
      omittedPassages: [
        { path: "1.md", reason: "evidence_observation_bound" },
        { path: "2.md", reason: "evidence_observation_bound" },
      ],
    });
  });

  it("names a document whose passage would pass the bound the prepared rules leave", async () => {
    const rules = Array.from({ length: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS - 1 }, (_, index) =>
      instruction(`docs/instructions/generated/rule_${index.toString(16).padStart(24, "0")}.md`),
    );
    expect(
      await prepare({
        documents: {
          "1.md": "cancellation\n",
          "2.md": `cancellation ${"other words ".repeat(20)}\n`,
        },
        evidenceMaximumBytes: 4096,
        instructionMaximumBytes: 1024 * 1024,
        instructions: rules,
      }),
    ).toEqual({
      passages: ["1.md"],
      omittedPassages: [{ path: "2.md", reason: "evidence_observation_bound" }],
    });
  });

  it("names every candidate when the preparation has no plan", async () => {
    const prepared = await prepareReadme(sha256(Buffer.from("changed since")));
    expect(prepared.result.plan).toBeNull();
    expect(prepared.passages).toEqual([]);
    expect(prepared.omittedPassages).toEqual([
      { path: "README.md", reason: "evidence_not_prepared" },
    ]);
  });

  it("withholds prepared text and names its document when the document changes before the plan", async () => {
    const prepareEvidence = evidencePreparation.prepareRepositoryQualityEvidence;
    const passagePaths: string[] = [];
    vi.spyOn(evidencePreparation, "prepareRepositoryQualityEvidence").mockImplementation(
      async (input) => {
        const evidence = await prepareEvidence(input);
        passagePaths.push(...evidence.passages.map(({ path }) => path));
        await writeFile(resolve(input.root, "README.md"), "# Runtime\nChanged.\n");
        return evidence;
      },
    );
    const prepared = await prepareReadme(sha256(Buffer.from(README)));
    expect(passagePaths).toEqual(["README.md"]);
    expect(prepared.result.plan).toBeNull();
    expect(prepared.passages).toEqual([]);
    expect(prepared.omittedPassages).toEqual([
      { path: "README.md", reason: "evidence_not_prepared" },
    ]);
  });
});

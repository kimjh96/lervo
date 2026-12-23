import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { MAX_CONTEXT_SOURCE_BYTES, type InstructionSource } from "@lervo/context";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { sha256, type KnowledgeQueryHit } from "@lervo/repository-knowledge";
import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS, type ContextQualityRequest } from "@lervo/schemas";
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
  it("reads the first five it can and names an oversized or lower hit", () => {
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
    ]);
    expect(omitted).toEqual([
      {
        path: "log.md",
        reason: "evidence_source_too_large",
        bytes: MAX_CONTEXT_SOURCE_BYTES + 1,
        maximumBytes: MAX_CONTEXT_SOURCE_BYTES,
      },
      { path: "6.md", reason: "evidence_rank_limit" },
    ]);
  });

  it("names what an earlier document left too few bytes for, and one with no matching section", async () => {
    const first = `# First\ncancellation ${"x".repeat(300)}\n`;
    const second = `# Second\ncancellation ${"y".repeat(300)}\n`;
    const result = await prepare({
      documents: { "1.md": first, "2.md": second, "3.md": `# Third\n${"other ".repeat(100)}\n` },
      evidenceMaximumBytes: 400,
    });
    expect(result).toEqual({
      passages: ["1.md"],
      omittedPassages: [
        {
          path: "2.md",
          reason: "evidence_over_budget",
          bytes: Buffer.byteLength(second),
          maximumBytes: 400 - Buffer.byteLength(first) - 2,
        },
        { path: "3.md", reason: "evidence_no_matching_section" },
      ],
    });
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

  it("names a document whose sections would pass the bound the prepared rules leave", async () => {
    const rules = Array.from({ length: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS - 2 }, (_, index) =>
      instruction(`docs/instructions/generated/rule_${index.toString(16).padStart(24, "0")}.md`),
    );
    const document = `${"## Exception\nx\n## Other\ny\n".repeat(3)}## Cancellation\nStop.\n`;
    expect(
      await prepare({
        documents: { "1.md": document, "2.md": "cancellation\n" },
        evidenceMaximumBytes: Buffer.byteLength(document) - 1,
        instructionMaximumBytes: 1024 * 1024,
        instructions: rules,
      }),
    ).toEqual({
      passages: ["2.md"],
      omittedPassages: [{ path: "1.md", reason: "evidence_observation_bound" }],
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

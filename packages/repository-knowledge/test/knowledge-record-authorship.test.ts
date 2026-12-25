// Which records Lervo can prove its own (ADR-0935, decision 5): the store move takes only these
// from a checkout without a commit.
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";

import {
  createDocumentMoveLineage,
  knowledgeRecordKindHasAuthorship,
  lervoWroteKnowledgeRecord,
  lineageRecordsAgree,
  shardedKnowledgeArtifactPath,
  stableId,
} from "../src/index.js";

const scope = { repositoryRoot: "/repository", projectId: "prj_authorship" };
const hash = `sha256:${"a".repeat(64)}`;
const encode = (text: string) => new TextEncoder().encode(text);

const ids = { candidateId: `knorm_${"1".repeat(24)}`, operationId: `kdocop_${"2".repeat(24)}` };

function normalization(changed: Record<string, unknown> = {}) {
  const recordId = stableId("knormdoc", ids);
  const record = {
    schemaVersion: 2,
    recordId,
    ...ids,
    sourcePath: "docs/guide.md",
    sourceContentHash: hash,
    outputLanguage: "en",
    formatVersion: "lervo.document.v1",
    profile: "reference",
    compiler: { provider: "background" },
    sourceUnitVersionIds: ["unit_1"],
    resourceBindings: [],
    byteOwnership: { owner: "reviewer", rewritePolicy: "reviewed_exact" },
    outputs: [{ path: "docs/guide.md", contentHash: hash, byteCount: 12 }],
    ...changed,
  };
  return {
    path: shardedKnowledgeArtifactPath(
      ".lervo/knowledge/document-normalizations",
      record.recordId,
      "yaml",
    ),
    text: stringify(record, { sortMapEntries: true }),
  };
}

function move(fromPath: string, toPath: string) {
  const lineage = createDocumentMoveLineage({
    projectId: scope.projectId,
    operationId: stableId("kdocop", { fromPath, toPath }),
    fromPath,
    toPath,
    identityPath: fromPath,
    sourceId: stableId("src", { projectId: scope.projectId, path: fromPath }),
    sourceContentHash: hash,
    sourceUnitIds: ["unit_1"],
  });
  return { path: lineage.file, text: lineage.content };
}

const wrote = (
  kind: "normalization_result" | "citation" | "owner_rule",
  file: { path: string; text: string },
) => lervoWroteKnowledgeRecord(kind, { path: file.path, bytes: encode(file.text) }, scope);

describe("knowledge record authorship", () => {
  it("knows its own records in the form it writes them", () => {
    expect(wrote("normalization_result", normalization())).toBe(true);
    expect(wrote("citation", move("docs/old.md", "docs/new.md"))).toBe(true);
  });

  it("proves nothing about an owner rule", () => {
    expect(knowledgeRecordKindHasAuthorship("owner_rule")).toBe(false);
    expect(wrote("owner_rule", normalization())).toBe(false);
  });

  const edits: [string, (text: string) => string][] = [
    ["a comment", (text) => `# kept by hand\n${text}`],
    ["a blank line", (text) => `${text}\n`],
    ["a field Lervo does not write", (text) => `${text}zNote: mine\n`],
    ["bytes that are not a record", () => "just: text\n"],
    ["bytes that are not YAML", () => "a: [1\n"],
  ];
  it.each(edits)("does not take a record with %s for its own", (_name, edit) => {
    const lineage = move("docs/old.md", "docs/new.md");
    const record = normalization();
    expect(wrote("normalization_result", { ...record, text: edit(record.text) })).toBe(false);
    expect(wrote("citation", { ...lineage, text: edit(lineage.text) })).toBe(false);
  });

  it("does not take a normalization record whose ID does not cover it", () => {
    expect(
      wrote("normalization_result", normalization({ operationId: `kdocop_${"3".repeat(24)}` })),
    ).toBe(false);
  });

  it("does not take a record at another path or a lineage of another project", () => {
    const lineage = move("docs/old.md", "docs/new.md");
    expect(wrote("citation", { ...lineage, path: `${lineage.path}.yaml` })).toBe(false);
    expect(
      lervoWroteKnowledgeRecord(
        "citation",
        { path: lineage.path, bytes: encode(lineage.text) },
        { ...scope, projectId: "prj_other" },
      ),
    ).toBe(false);
  });

  it("tells lineage that can stand together from lineage that contradicts", () => {
    const files = (...moves: { path: string; text: string }[]) =>
      moves.map(({ path, text }) => ({ path, bytes: encode(text) }));
    const first = move("docs/old.md", "docs/new.md");
    expect(lineageRecordsAgree(files(first, move("docs/a.md", "docs/b.md")), scope)).toBe(true);
    expect(lineageRecordsAgree(files(first, move("docs/old.md", "docs/c.md")), scope)).toBe(false);
  });
});

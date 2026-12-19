// ADR-0852, section 5: which selected canon governs a turn's edits, and which the turn missed.
import { describe, expect, it } from "vitest";

import { buildRelationWeb, governingIndexFromRelationWeb } from "@lervo/repository-knowledge";

import { turnGovernanceVerdict } from "../src/turn-governance-verdict.js";

const checkout = "/work/repo";
const DECISION = "docs/decisions/0001-upgrade.md";
const SPECIFICATION = "docs/specifications/cli.md";
const CHANGE = "apps/cli/src/upgrade.ts";

const index = governingIndexFromRelationWeb(
  buildRelationWeb({
    documents: [
      { path: DECISION, content: `# Upgrade\n\n\`${CHANGE}\`\n`, role: "canonical_documents" },
      { path: SPECIFICATION, content: "# CLI\n\n`apps/cli/`\n", role: "canonical_documents" },
    ],
    trackedFiles: [DECISION, SPECIFICATION, CHANGE],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  }).web,
);

const read = (...paths: string[]) => ({
  kind: "read" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});
const wrote = (...paths: string[]) => ({
  kind: "write" as const,
  paths: paths.map((path) => `${checkout}/${path}`),
});

function verdict(input: {
  changedPaths?: string[];
  selectedPaths?: string[];
  steps: Parameters<typeof turnGovernanceVerdict>[0]["steps"];
}) {
  return turnGovernanceVerdict({
    index,
    changedPaths: [CHANGE],
    selectedPaths: [DECISION, SPECIFICATION],
    query: "ran",
    checkout,
    ...input,
  });
}

describe("the turn's governance verdict", () => {
  it("misses a source read only after the edit, and not one read before it", () => {
    expect(
      verdict({
        steps: { status: "observed", steps: [read(DECISION), wrote(CHANGE), read(SPECIFICATION)] },
      }),
    ).toEqual({
      namedChanges: [CHANGE],
      governedChanges: [CHANGE],
      governing: [DECISION, SPECIFICATION],
      missed: [SPECIFICATION],
      query: "ran",
    });
  });

  it("takes an edit no file tool shows as the turn's last step", () => {
    // A shell command made the edit, so a read anywhere in the turn came before it.
    expect(verdict({ steps: { status: "observed", steps: [read(SPECIFICATION)] } }).missed).toEqual(
      [DECISION],
    );
  });

  it("does not miss a source the turn changed itself, and skips Markdown changes", () => {
    const own = verdict({
      changedPaths: [CHANGE, DECISION],
      steps: { status: "observed", steps: [wrote(CHANGE)] },
    });
    expect(own.namedChanges).toEqual([CHANGE]);
    expect(own.missed).toEqual([SPECIFICATION]);
  });

  it("lets only selected canon govern, and keeps unknown reads unknown", () => {
    const unselected = verdict({
      selectedPaths: [],
      steps: { status: "observed", steps: [wrote(CHANGE)] },
    });
    expect(unselected).toMatchObject({
      namedChanges: [CHANGE],
      governedChanges: [],
      governing: [],
      missed: [],
    });
    expect(
      verdict({ steps: { status: "unknown", reason: "transcript_truncated" } }).missed,
    ).toBeNull();
  });
});

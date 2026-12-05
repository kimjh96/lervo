import { describe, expect, it } from "vitest";

import {
  documentFreshnessKind,
  type DocumentFreshnessKind,
} from "../src/document-freshness-kind.js";
import {
  documentFreshnessArea,
  documentFreshnessAreas,
  documentFreshnessSummarySet,
  documentFreshnessSummarySetChange,
} from "../src/document-freshness-summary-set.js";
import {
  documentFreshnessSuspicionActionable,
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessSuspicionResult,
} from "../src/document-freshness-suspicion.js";
import { defaultDocumentFreshnessPolicy } from "../src/document-freshness-contract.js";
import { extractRelationDocument } from "../src/relation-web-extraction.js";
import { buildRelationWeb } from "../src/relation-web.js";
import type { RelationChange } from "../src/relation-web-suspects.js";

/**
 * A small model of this repository around the ADR-0716 section 8 cases: the README and three other
 * summaries, the architecture documents the README links, and the decision records whose headers
 * reach them.
 */
const base: Record<string, string> = {
  "README.md": [
    "# Lervo",
    "",
    "Read [the system](docs/architecture/system.md) and [the vision](docs/product/vision.md).",
    "Execution is in [execution](docs/specifications/execution.md).",
    "Agents follow [the organization](docs/architecture/agent-organization.md).",
    "Hosts follow [hub and nodes](docs/architecture/hub-and-nodes.md).",
    "Contributors read [AGENTS.md](AGENTS.md).",
  ].join("\n"),
  "AGENTS.md": [
    "# Agents",
    "",
    "Read [the vision](docs/product/vision.md), [execution](docs/specifications/execution.md),",
    "[the roadmap](docs/roadmap/v0.md), and [commits](docs/foundation/commit-convention.md).",
  ].join("\n"),
  "docs/product/vision.md":
    "# Vision\n\nSee [execution](../specifications/execution.md), [the system](../architecture/system.md), and [the roadmap](../roadmap/v0.md).\n",
  "docs/specifications/execution.md":
    "# Execution\n\nSee [the vision](../product/vision.md), [the system](../architecture/system.md), and [the roadmap](../roadmap/v0.md).\n",
  "docs/architecture/system.md":
    "# System\n\nThe Hub follows [ADR-0688](../decisions/0688-hub.md) and runs `packages/hub/src/server.ts`.\n",
  "docs/architecture/agent-organization.md":
    "# Organization\n\nAgents follow [ADR-0394](../decisions/0394-organization.md).\n",
  "docs/architecture/hub-and-nodes.md":
    "# Hub and nodes\n\nSee [ADR-0383](../decisions/0383-hub.md) and [ADR-0688](../decisions/0688-hub.md).\n",
  "docs/architecture/history-notes.md": "# Notes\n\nThe Hub once followed ADR-0688.\n",
  "docs/roadmap/v0.md": "# Roadmap\n\nShip `packages/cli/src/main.ts`.\n",
  "docs/foundation/commit-convention.md": "# Commits\n\nUse `scripts/commit.mjs`.\n",
  "docs/decisions/0383-hub.md": "# ADR-0383: Hub\n\nStatus: `accepted`\n",
  "docs/decisions/0394-organization.md": "# ADR-0394: Organization\n\nStatus: `accepted`\n",
  "docs/decisions/0688-hub.md":
    "# ADR-0688: Hub v2\n\nStatus: `accepted`\n\n## Decision\n\nRun `packages/hub/src/server.ts`.\n",
  "docs/decisions/0687-store.md": [
    "# ADR-0687: Store",
    "",
    "Status: `proposed`",
    "Changes: [AGENTS.md invariant 4](../../AGENTS.md#invariants) (what is canonical)",
    "",
    "## Decision",
    "",
    "Keep knowledge in the store.",
  ].join("\n"),
};

const recordRoots = defaultDocumentFreshnessPolicy.recordRoots;

function web(documents: Record<string, string>) {
  return buildRelationWeb({
    documents: Object.entries(documents).map(([path, content]) => ({
      path,
      content,
      role: "canonical_documents",
    })),
    trackedFiles: [
      ...Object.keys(documents),
      "packages/hub/src/server.ts",
      "packages/cli/src/main.ts",
      "scripts/commit.mjs",
    ],
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: ["docs/archive"],
    observedRevision: "rev",
  }).web;
}

function kindOf(documents: Record<string, string>) {
  const built = web(documents);
  return (path: string): DocumentFreshnessKind =>
    documentFreshnessKind({
      path,
      recordRoots,
      historical: built.documents.get(path)?.historical ?? false,
      toolGenerated: false,
    });
}

function suspicionsAfter(
  before: Record<string, string>,
  after: Record<string, string>,
  change: Omit<RelationChange, "previousExtractions">,
  options: {
    minimumAreas?: number;
    pointer?: Parameters<typeof documentFreshnessSuspicionsFor>[0]["pointer"];
  } = {},
): DocumentFreshnessSuspicionResult {
  const previousExtractions = new Map(
    change.changedPaths
      .filter((path) => before[path] !== undefined)
      .map((path) => [
        path,
        extractRelationDocument({ path, content: before[path]!, observedRevision: "before" }),
      ]),
  );
  return documentFreshnessSuspicionsFor({
    web: web(after),
    change: { ...change, previousExtractions },
    kindOf: kindOf(after),
    summaryMinimumAreas: options.minimumAreas ?? 4,
    ...(options.pointer === undefined ? {} : { pointer: options.pointer }),
  });
}

function reasonsOf(result: DocumentFreshnessSuspicionResult): Record<string, string[]> {
  return Object.fromEntries(
    result.suspicions.map((suspicion) => [
      suspicion.documentPath,
      suspicion.reasons.map(
        (reason) =>
          `${reason.reason} ${reason.target}${reason.via === null ? "" : ` via ${reason.via}`}`,
      ),
    ]),
  );
}

describe("ADR-0716 document kinds", () => {
  it("classifies records first, then historical, tool-generated, and living documents", () => {
    const kind = (path: string, historical = false, toolGenerated = false) =>
      documentFreshnessKind({ path, recordRoots, historical, toolGenerated });
    expect(kind("docs/decisions/0001-a.md")).toBe("record");
    expect(kind("docs/evidence/quality/replay.md", true)).toBe("record");
    expect(kind(".changes/relint_1.yaml")).toBe("record");
    expect(kind("docs/decisionsish/a.md")).toBe("living");
    expect(kind("docs/archive/old.md", true)).toBe("historical");
    expect(kind("docs/instructions/generated/a.md", false, true)).toBe("tool_generated");
    expect(kind(".agents/skills/a/SKILL.md")).toBe("living");
  });
});

describe("ADR-0716 summary set", () => {
  it("counts the document's own area and derives the set from strong links to living documents", () => {
    expect(documentFreshnessArea("README.md")).toBe(".");
    expect(documentFreshnessArea("docs/specifications/execution.md")).toBe("docs/specifications");
    expect(documentFreshnessArea("docs/guide.md")).toBe("docs");
    expect(documentFreshnessArea(".agents/skills/a/SKILL.md")).toBe(".agents");
    const set = documentFreshnessSummarySet({
      web: web(base),
      living: (path) => kindOf(base)(path) === "living",
      minimumAreas: 4,
    });
    expect(set).toEqual([
      { documentPath: "AGENTS.md", areas: 5 },
      { documentPath: "README.md", areas: 4 },
      { documentPath: "docs/product/vision.md", areas: 4 },
      { documentPath: "docs/specifications/execution.md", areas: 4 },
    ]);
  });

  it("makes a docs/product document linking three other areas and one docs/product document a summary at 4", () => {
    const documents = {
      "docs/product/brief.md":
        "# Brief\n\n[A](../specifications/a.md) [B](../architecture/b.md) [C](../roadmap/c.md) [D](d.md)\n",
      "docs/product/d.md": "# D\n",
      "docs/specifications/a.md": "# A\n",
      "docs/architecture/b.md": "# B\n",
      "docs/roadmap/c.md": "# C\n",
    };
    const living = (path: string) => kindOf(documents)(path) === "living";
    const at = (minimumAreas: number) =>
      documentFreshnessSummarySet({ web: web(documents), living, minimumAreas }).map(
        (item) => item.documentPath,
      );
    expect(at(4)).toEqual(["docs/product/brief.md"]);
    expect(at(5)).toEqual([]);
  });

  it("never counts links to records toward the set", () => {
    const documents = {
      "docs/product/brief.md":
        "# Brief\n\n[A](../decisions/0001-a.md) [B](../evidence/b.md) [C](../research/c.md)\n",
      "docs/decisions/0001-a.md": "# ADR-0001: A\n",
      "docs/evidence/b.md": "# B\n",
      "docs/research/c.md": "# C\n",
    };
    const living = (path: string) => kindOf(documents)(path) === "living";
    expect(documentFreshnessSummarySet({ web: web(documents), living, minimumAreas: 2 })).toEqual(
      [],
    );
  });

  it("reports a summary that leaves the set with its areas after the change", () => {
    const after = {
      ...base,
      "README.md": [
        "# Lervo",
        "",
        "Read [the vision](docs/product/vision.md).",
        "Execution is in [execution](docs/specifications/execution.md).",
      ].join("\n"),
    };
    const living = (documents: Record<string, string>) => (path: string) =>
      kindOf(documents)(path) === "living";
    const before = documentFreshnessSummarySet({
      web: web(base),
      living: living(base),
      minimumAreas: 4,
    });
    const now = documentFreshnessSummarySet({
      web: web(after),
      living: living(after),
      minimumAreas: 4,
    });
    const afterWeb = web(after);
    expect(
      documentFreshnessSummarySetChange({
        before,
        after: now,
        areasAfter: (path) => documentFreshnessAreas(afterWeb, path, living(after)),
      }),
    ).toEqual({ added: [], removed: [{ documentPath: "README.md", areas: 3 }] });
  });
});

describe("ADR-0716 suspicion by connection", () => {
  it("#715: names the README through edited summaries and superseded targets of linked documents", () => {
    const after = {
      ...base,
      "docs/decisions/0673-ade.md": [
        "# ADR-0673: The ADE is the reference surface",
        "",
        "Status: `accepted`",
        "Supersedes: [ADR-0394](0394-organization.md), [ADR-0383](0383-hub.md)",
      ].join("\n"),
      "docs/product/vision.md": `${base["docs/product/vision.md"]}\nThe ADE is the reference surface.\n`,
      "docs/specifications/execution.md": `${base["docs/specifications/execution.md"]}\nThe ADE runs turns.\n`,
    };
    const result = suspicionsAfter(base, after, {
      changedPaths: [
        "docs/decisions/0673-ade.md",
        "docs/product/vision.md",
        "docs/specifications/execution.md",
      ],
      deletedPaths: [],
    });
    const reasons = reasonsOf(result);
    expect(reasons["docs/architecture/agent-organization.md"]).toEqual([
      "target_superseded path:docs/decisions/0394-organization.md via docs/decisions/0673-ade.md",
    ]);
    expect(reasons["docs/architecture/hub-and-nodes.md"]).toEqual([
      "target_superseded path:docs/decisions/0383-hub.md via docs/decisions/0673-ade.md",
    ]);
    expect(reasons["README.md"]).toEqual([
      "linked_document_suspect path:docs/architecture/agent-organization.md via docs/decisions/0394-organization.md",
      "linked_document_suspect path:docs/architecture/hub-and-nodes.md via docs/decisions/0383-hub.md",
      "linked_summary_changed path:docs/product/vision.md",
      "linked_summary_changed path:docs/specifications/execution.md",
    ]);
    expect(result.suspicions.find((item) => item.documentPath === "README.md")?.summary).toBe(true);
    expect(Object.keys(reasons).some((path) => path.startsWith("docs/decisions/"))).toBe(false);
  });

  it("#880: a superseded record reaches system.md and hub-and-nodes.md, and the README through them", () => {
    const after = {
      ...base,
      "docs/decisions/0694-retire.md":
        "# ADR-0694: Retire the Hub\n\nStatus: `accepted`\nSupersedes: [ADR-0688](0688-hub.md)\n",
    };
    const reasons = reasonsOf(
      suspicionsAfter(base, after, {
        changedPaths: ["docs/decisions/0694-retire.md"],
        deletedPaths: [],
      }),
    );
    expect(reasons["docs/architecture/system.md"]).toEqual([
      "target_superseded path:docs/decisions/0688-hub.md via docs/decisions/0694-retire.md",
    ]);
    expect(reasons["docs/architecture/hub-and-nodes.md"]).toEqual([
      "target_superseded path:docs/decisions/0688-hub.md via docs/decisions/0694-retire.md",
    ]);
    expect(reasons["README.md"]).toEqual([
      "linked_document_suspect path:docs/architecture/hub-and-nodes.md via docs/decisions/0688-hub.md",
      "linked_document_suspect path:docs/architecture/system.md via docs/decisions/0688-hub.md",
    ]);
    // A bare `ADR-0688` mention is a weak edge; the lifecycle resolves it, and no agent sees it.
    expect(reasons["docs/architecture/history-notes.md"]).toBeUndefined();
  });

  it("#993: an edit to the summary AGENTS.md reaches the README that links it", () => {
    const after = {
      ...base,
      "AGENTS.md": `${base["AGENTS.md"]}\n4. Knowledge lives in the store.\n`,
    };
    const reasons = reasonsOf(
      suspicionsAfter(base, after, { changedPaths: ["AGENTS.md"], deletedPaths: [] }),
    );
    expect(reasons["README.md"]).toEqual(["linked_summary_changed path:AGENTS.md"]);
  });

  it("acceptance declares again, and Changes: is an amend edge (ADR-0687 at 75d4cad5b)", () => {
    const accepted = {
      ...base,
      "docs/decisions/0687-store.md": base["docs/decisions/0687-store.md"]!.replace(
        "Status: `proposed`",
        "Status: `accepted`",
      ),
    };
    const reasons = reasonsOf(
      suspicionsAfter(base, accepted, {
        changedPaths: ["docs/decisions/0687-store.md"],
        deletedPaths: [],
      }),
    );
    expect(reasons["AGENTS.md"]).toEqual([
      "amended path:docs/decisions/0687-store.md via docs/decisions/0687-store.md",
    ]);
    expect(reasons["README.md"]).toEqual([
      "linked_document_suspect path:AGENTS.md via docs/decisions/0687-store.md",
      "target_amended path:AGENTS.md via docs/decisions/0687-store.md",
    ]);
    // Another edit to the accepted record declares nothing new.
    const edited = {
      ...accepted,
      "docs/decisions/0687-store.md": `${accepted["docs/decisions/0687-store.md"]}\nMore context.\n`,
    };
    expect(
      suspicionsAfter(accepted, edited, {
        changedPaths: ["docs/decisions/0687-store.md"],
        deletedPaths: [],
      }).suspicions,
    ).toEqual([]);
  });

  it("treats a restating reverse header line as not new (#409) and target_amended as informational", () => {
    const amending = {
      ...base,
      "docs/decisions/0700-amend.md":
        "# ADR-0700: Amend\n\nStatus: `accepted`\nAmends: [ADR-0383](0383-hub.md)\n",
    };
    const fresh = suspicionsAfter(base, amending, {
      changedPaths: ["docs/decisions/0700-amend.md"],
      deletedPaths: [],
    });
    const hub = fresh.suspicions.find(
      (item) => item.documentPath === "docs/architecture/hub-and-nodes.md",
    )!;
    expect(hub.reasons.map((reason) => reason.reason)).toEqual(["target_amended"]);
    expect(documentFreshnessSuspicionActionable(hub)).toBe(false);
    const reverse = {
      ...amending,
      "docs/decisions/0383-hub.md":
        "# ADR-0383: Hub\n\nStatus: `accepted`\nAmended by: [ADR-0700](0700-amend.md)\n",
    };
    expect(
      suspicionsAfter(amending, reverse, {
        changedPaths: ["docs/decisions/0383-hub.md"],
        deletedPaths: [],
      }).suspicions,
    ).toEqual([]);
    // Both lines new in one change still declare the amendment once.
    const together = suspicionsAfter(base, reverse, {
      changedPaths: ["docs/decisions/0700-amend.md", "docs/decisions/0383-hub.md"],
      deletedPaths: [],
    });
    expect(reasonsOf(together)["docs/architecture/hub-and-nodes.md"]).toEqual([
      "target_amended path:docs/decisions/0383-hub.md via docs/decisions/0700-amend.md",
    ]);
  });

  it("lets a code change reach the naming document but not the summaries that link it", () => {
    const reasons = reasonsOf(
      suspicionsAfter(base, base, {
        changedPaths: ["packages/hub/src/server.ts"],
        deletedPaths: [],
      }),
    );
    expect(reasons).toEqual({
      "docs/architecture/system.md": ["path_changed path:packages/hub/src/server.ts"],
    });
  });

  it("gives a summary naming a document only by a backticked path the same answer in the set and the rule", () => {
    const documents = {
      ...base,
      "docs/foundation/map.md":
        "# Map\n\nSee `docs/architecture/system.md`, `docs/roadmap/v0.md`, and `docs/product/vision.md`.\n",
    };
    const living = (path: string) => kindOf(documents)(path) === "living";
    const set = documentFreshnessSummarySet({ web: web(documents), living, minimumAreas: 4 });
    expect(set).toContainEqual({ documentPath: "docs/foundation/map.md", areas: 4 });
    const after = {
      ...documents,
      "docs/decisions/0694-retire.md":
        "# ADR-0694: Retire the Hub\n\nStatus: `accepted`\nSupersedes: [ADR-0688](0688-hub.md)\n",
    };
    expect(
      reasonsOf(
        suspicionsAfter(documents, after, {
          changedPaths: ["docs/decisions/0694-retire.md"],
          deletedPaths: [],
        }),
      )["docs/foundation/map.md"],
    ).toEqual([
      "linked_document_suspect path:docs/architecture/system.md via docs/decisions/0688-hub.md",
    ]);
  });

  it("keeps removal and move reasons on a pointer edge and drops the rest", () => {
    const pointer = ({ documentPath, target }: { documentPath: string; target: string }) =>
      documentPath === "docs/roadmap/v0.md" && target === "path:packages/cli/src/main.ts";
    expect(
      suspicionsAfter(
        base,
        base,
        { changedPaths: ["packages/cli/src/main.ts"], deletedPaths: [] },
        { pointer },
      ).suspicions,
    ).toEqual([]);
    expect(
      reasonsOf(
        suspicionsAfter(
          base,
          base,
          { changedPaths: [], deletedPaths: ["packages/cli/src/main.ts"] },
          { pointer },
        ),
      )["docs/roadmap/v0.md"],
    ).toContain("path_removed path:packages/cli/src/main.ts");
  });

  it("never makes a record suspect, and a removal reaches the summaries that link the document", () => {
    const reasons = reasonsOf(
      suspicionsAfter(base, base, {
        changedPaths: [],
        deletedPaths: ["packages/hub/src/server.ts"],
      }),
    );
    // ADR-0688 names the removed path too, but a record is never suspect.
    expect(Object.keys(reasons)).toEqual([
      "README.md",
      "docs/architecture/system.md",
      "docs/product/vision.md",
      "docs/specifications/execution.md",
    ]);
    expect(reasons["README.md"]).toEqual([
      "linked_document_suspect path:docs/architecture/system.md via packages/hub/src/server.ts",
    ]);
  });
});

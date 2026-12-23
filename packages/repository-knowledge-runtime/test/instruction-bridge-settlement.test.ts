import {
  INSTRUCTION_BRIDGE_DIRECTORY,
  rebindInstructionBridgeRecord,
  sha256,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { canonicalDraftKey } from "../src/canonical-disposition-ledger.js";
import { selectSettledKnowledgeOutputs } from "../src/knowledge-output-selection.js";
import { knowledgeStoreViewGroups } from "../src/knowledge-store-view-classify.js";

const BRIDGE = `${INSTRUCTION_BRIDGE_DIRECTORY}/ab/kbridge_ab.yaml`;
const NORMALIZATION = ".lervo/knowledge/document-normalizations/ab/r.yaml";
const encode = (text: string) => new TextEncoder().encode(text);

/** A bridge record bound to these entrypoint bytes. */
function bridge(agents: string, claude: string): string {
  const unbound = encode(
    [
      "schemaVersion: 1",
      "bridgeId: kbridge_ab",
      "profile:",
      "  id: claude_agents_import_v1",
      "  version: 1",
      "  provider: claude",
      "  discoveryContract: claude-code-memory-import",
      "canonical:",
      "  path: AGENTS.md",
      `  contentHash: ${sha256("unbound")}`,
      "target:",
      "  path: CLAUDE.md",
      `  contentHash: ${sha256("unbound")}`,
      "  blockId: provider_entry",
      `  managedContentHash: ${sha256("block")}`,
      "",
    ].join("\n"),
  );
  return rebindInstructionBridgeRecord(unbound, (path) =>
    sha256(path === "AGENTS.md" ? agents : claude),
  )!;
}

describe("instruction bridge records under store authority (ADR-0912)", () => {
  const normalization = encode("sourcePath: AGENTS.md\noutputs:\n  - path: AGENTS.md\n");

  it("groups a changed record with the effects that changed its entrypoints", () => {
    const groups = knowledgeStoreViewGroups(
      new Map<string, Uint8Array | null>([
        [NORMALIZATION, normalization],
        [BRIDGE, encode(bridge("new", "new"))],
        ["AGENTS.md", encode("new")],
        ["CLAUDE.md", encode("new")],
        ["docs/other.md", encode("other")],
      ]),
    );
    expect(groups.map((group) => [...group].sort())).toEqual([
      [BRIDGE, NORMALIZATION, "AGENTS.md", "CLAUDE.md"].sort(),
      ["docs/other.md"],
    ]);
  });

  it("keeps a record alone when no entrypoint changed or it cannot be read", () => {
    const alone = (bytes: Uint8Array, path: string) =>
      knowledgeStoreViewGroups(
        new Map<string, Uint8Array | null>([
          [BRIDGE, bytes],
          [path, encode("new")],
        ]),
      );
    expect(alone(encode(bridge("a", "b")), "docs/other.md")).toEqual([[BRIDGE], ["docs/other.md"]]);
    expect(alone(encode("not a record"), "AGENTS.md")).toEqual([[BRIDGE], ["AGENTS.md"]]);
  });
});

describe("settled instruction bridge records (ADR-0912)", () => {
  /**
   * Selects from a tree where AGENTS.md was rewritten from its committed bytes: by a reviewed
   * normalization, by an integrated draft, or by a developer, whose edit is no output of Lervo's.
   */
  const select = (files: {
    committedClaude: string;
    claude: string;
    record: string;
    by?: "normalization" | "draft" | "developer";
    committedRecord?: string | null;
  }) => {
    const by = files.by ?? "normalization";
    const committedRecord =
      files.committedRecord === undefined
        ? bridge("committed", files.committedClaude)
        : files.committedRecord;
    const current = new Map([
      ["AGENTS.md", sha256("rewritten")],
      ["CLAUDE.md", sha256(files.claude)],
      [BRIDGE, sha256(files.record)],
      [NORMALIZATION, sha256("record")],
    ]);
    const head = new Map([
      ["AGENTS.md", sha256("committed")],
      ["CLAUDE.md", sha256(files.committedClaude)],
    ]);
    return selectSettledKnowledgeOutputs({
      dirty: new Map(
        ["AGENTS.md", BRIDGE]
          .concat(by === "normalization" ? [NORMALIZATION] : [])
          .concat(files.claude === files.committedClaude ? [] : ["CLAUDE.md"])
          .map((path) => [path, "present"] as const),
      ),
      head: async (path) => head.get(path) ?? null,
      current: (path) => current.get(path)!,
      drafts: new Map(
        by === "draft"
          ? [[canonicalDraftKey("AGENTS.md", sha256("rewritten")), sha256("committed")]]
          : [],
      ),
      records:
        by === "normalization"
          ? [
              {
                path: NORMALIZATION,
                reviewedRewritePaths: ["AGENTS.md"],
                source: { sourcePath: "AGENTS.md", sourceContentHash: sha256("committed") },
              },
            ]
          : [],
      deletedRecordSource: async () => null,
      committedBridge: async (path) =>
        path === BRIDGE && committedRecord !== null ? encode(committedRecord) : null,
    });
  };

  it("commits the record with the entrypoint it binds", async () => {
    expect(
      await select({
        committedClaude: "claude",
        claude: "claude",
        record: bridge("rewritten", "claude"),
      }),
    ).toEqual([BRIDGE, NORMALIZATION, "AGENTS.md"].sort());
  });

  it.each(["normalization", "draft"] as const)(
    "holds an entrypoint a %s rewrote while its record binds uncommitted developer bytes",
    async (by) => {
      expect(
        await select({
          committedClaude: "claude",
          claude: "developer edit",
          record: bridge("rewritten", "developer edit"),
          by,
        }),
      ).toEqual([]);
    },
  );

  it("leaves a record HEAD does not hold to the change that adds the bridge", async () => {
    expect(
      await select({
        committedClaude: "claude",
        claude: "claude",
        record: bridge("rewritten", "claude"),
        committedRecord: null,
      }),
    ).toEqual([NORMALIZATION, "AGENTS.md"].sort());
  });

  it("commits no record on its own, even one that would mend a stale committed binding", async () => {
    expect(
      await select({
        committedClaude: "claude",
        claude: "claude",
        record: bridge("committed", "claude"),
        by: "developer",
        committedRecord: bridge("earlier", "claude"),
      }),
    ).toEqual([]);
  });
});

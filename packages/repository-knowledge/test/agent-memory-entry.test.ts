import { describe, expect, it } from "vitest";

import {
  agentMemoryEntryProblem,
  agentMemoryHoldsByItsPaths,
  agentMemoryItemId,
  agentMemorySaidAt,
  parseAgentMemoryEntry,
  serializeAgentMemoryEntry,
  type AgentMemoryEntry,
} from "../src/index.js";

const agentId = `agt_${"a".repeat(24)}`;

function entry(overrides: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: `wsp_${"b".repeat(24)}`,
    subject: "knowledge-store/schema-21",
    kind: "decision",
    text: "Schema 21 reads any item kind of the pattern; writers publish only known kinds.",
    scope: { paths: ["packages/schemas/src/"], actions: ["commit"] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [{ kind: "plan_item", itemId: `pli_${"c".repeat(24)}` }],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("agent memory entries (ADR-0693)", () => {
  it("keys an item by agent and subject, so a later entry on a subject merges", () => {
    const id = agentMemoryItemId(agentId, "knowledge-store/schema-21");
    expect(id).toMatch(/^memory_[a-f0-9]{24}$/u);
    expect(agentMemoryItemId(agentId, "knowledge-store/schema-21")).toBe(id);
    expect(agentMemoryItemId(agentId, "knowledge-store/schema-20")).not.toBe(id);
    expect(agentMemoryItemId(`agt_${"d".repeat(24)}`, "knowledge-store/schema-21")).not.toBe(id);
  });

  it("round-trips a well-formed entry and refuses a malformed one", () => {
    expect(agentMemoryEntryProblem(entry())).toBeNull();
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(entry()))).toEqual(entry());
    expect(parseAgentMemoryEntry(new TextEncoder().encode("not json"))).toBeNull();
    const { anchors: _anchors, ...withoutAnchors } = entry();
    expect(
      parseAgentMemoryEntry(new TextEncoder().encode(JSON.stringify(withoutAnchors))),
    ).toBeNull();
  });

  it("keeps a whole mark and the time of the words, and refuses a damaged one (ADR-1087)", () => {
    const shown = { in: "src/schema.ts", quote: "" };
    const outdatedPart = { words: "Schema 21", shown, at: "2026-12-02T10:00:00.000Z" };
    const marked = entry({
      outdatedParts: [outdatedPart],
      unmerged: [
        {
          text: "Another text.",
          kind: "decision",
          sessionDigest: null,
          recordedAt: "2026-12-01T09:00:00.000Z",
          outdatedParts: [outdatedPart],
        },
      ],
      writtenAt: "2026-12-01T10:00:00.000Z",
      recordedAt: "2026-12-02T10:00:00.000Z",
    });
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(marked))).toEqual(marked);
    expect(agentMemorySaidAt(marked)).toBe(Date.parse("2026-12-01T10:00:00.000Z"));
    expect(agentMemoryEntryProblem(entry({ outdatedParts: null }))).toBeNull();
    expect(agentMemoryEntryProblem(entry({ writtenAt: "before" }))).toMatch(/writtenAt/u);
    for (const damaged of [
      { ...outdatedPart, words: "" },
      { ...outdatedPart, shown: { ...shown, in: "" } },
      { words: "Schema 21", at: outdatedPart.at },
    ])
      expect(
        agentMemoryEntryProblem(
          entry({ outdatedParts: [outdatedPart, damaged as typeof outdatedPart] }),
        ),
      ).toMatch(/outdated part/u);
    const [kept] = marked.unmerged!;
    for (const outdatedParts of [[], Array.from({ length: 17 }, () => outdatedPart)]) {
      expect(agentMemoryEntryProblem(entry({ outdatedParts }))).toMatch(/outdated parts/u);
      expect(agentMemoryEntryProblem(entry({ unmerged: [{ ...kept!, outdatedParts }] }))).toMatch(
        /outdated parts/u,
      );
    }
  });

  it("keeps pathsFrom only as answered_turn, and holds by its paths only without it", () => {
    const hinted = entry({ pathsFrom: "answered_turn" });
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(hinted))).toEqual(hinted);
    expect(
      agentMemoryEntryProblem(entry({ pathsFrom: "owner" as unknown as "answered_turn" })),
    ).toMatch(/pathsFrom/u);
    expect(agentMemoryHoldsByItsPaths(entry())).toBe(true);
    expect(agentMemoryHoldsByItsPaths(hinted)).toBe(false);
    expect(agentMemoryHoldsByItsPaths(entry({ scope: { paths: [], actions: [] } }))).toBe(false);
    expect(agentMemoryHoldsByItsPaths(entry({ kind: "commitment" }))).toBe(false);
  });

  it("bounds the text and the subject, and keeps scope repository-relative", () => {
    expect(agentMemoryEntryProblem(entry({ text: "가".repeat(600) }))).toBeNull();
    expect(agentMemoryEntryProblem(entry({ text: "가".repeat(601) }))).toMatch(/600/u);
    expect(agentMemoryEntryProblem(entry({ text: " padded " }))).not.toBeNull();
    for (const subject of ["", "Upper/case", "a b", `a${"b".repeat(80)}`])
      expect(agentMemoryEntryProblem(entry({ subject })), subject).not.toBeNull();
    expect(
      agentMemoryEntryProblem(entry({ scope: { paths: ["/etc/passwd"], actions: [] } })),
    ).not.toBeNull();
  });

  it("needs a result to name evidence that can show it, and only a commitment to name its close", () => {
    expect(agentMemoryEntryProblem(entry({ kind: "result" }))).toMatch(/evidence/u);
    const file = { kind: "file" as const, path: "README.md", sha256: `sha256:${"e".repeat(64)}` };
    expect(
      agentMemoryEntryProblem(
        entry({ kind: "result", source: { ...entry().source, evidence: [file] } }),
      ),
    ).toMatch(/evidence/u);
    expect(
      agentMemoryEntryProblem(
        entry({
          kind: "result",
          source: { ...entry().source, evidence: [{ kind: "commit", sha: "e30ca7055" }] },
        }),
      ),
    ).toBeNull();
    const merge = { kind: "pull_request" as const, repository: "kimjh96/lervo", number: 888 };
    expect(agentMemoryEntryProblem(entry({ closesOn: [merge] }))).toMatch(/commitment/u);
    expect(agentMemoryEntryProblem(entry({ kind: "commitment", closesOn: [merge] }))).toBeNull();
  });

  it("keeps unmerged texts bounded like its own, each with its session and time (ADR-0726)", () => {
    const other = {
      text: "Another session's text.",
      kind: "result" as const,
      sessionDigest: `sha256:${"e".repeat(64)}`,
      recordedAt: "2026-12-01T09:00:00.000Z",
    };
    expect(agentMemoryEntryProblem(entry({ unmerged: [other] }))).toBeNull();
    expect(
      parseAgentMemoryEntry(serializeAgentMemoryEntry(entry({ unmerged: [other] }))),
    ).not.toBeNull();
    expect(agentMemoryEntryProblem(entry({ unmerged: [{ ...other, text: " padded " }] }))).toMatch(
      /An unmerged text is non-empty and trimmed/u,
    );
    expect(
      agentMemoryEntryProblem(entry({ unmerged: [{ ...other, recordedAt: "later" }] })),
    ).toMatch(/names its time/u);
    expect(agentMemoryEntryProblem(entry({ unmerged: Array(17).fill(other) }))).toMatch(
      /at most 16 unmerged texts/u,
    );
  });

  it("holds up to 512 exact files beside the folders of a large change (ADR-1074)", () => {
    const files = (count: number) => Array.from({ length: count }, (_, at) => `apps/s-${at}.ts`);
    const holding = (each: string[]) =>
      entry({ scope: { paths: ["apps/"], files: each, actions: [] } });
    const whole = holding(files(512));
    expect(agentMemoryEntryProblem(whole)).toBeNull();
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(whole))).toEqual(whole);
    for (const wrong of [[], files(513), ["/etc/hosts"], [""]]) {
      expect(agentMemoryEntryProblem(holding(wrong)), wrong[0] ?? "none").not.toBeNull();
      expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(holding(wrong)))).toBeNull();
    }
    const { files: _files, ...scope } = whole.scope;
    for (const shape of ["apps/s-0.ts", {}, null, [1]]) {
      const shaped = { ...whole, scope: { ...scope, files: shape } };
      const read = () => parseAgentMemoryEntry(new TextEncoder().encode(JSON.stringify(shaped)));
      expect(read(), JSON.stringify(shape)).toBeNull();
    }
  });
});

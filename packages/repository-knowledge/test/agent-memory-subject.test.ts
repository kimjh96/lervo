import { describe, expect, it } from "vitest";

import {
  agentMemoryEntryProblem,
  agentMemoryPathsSubject,
  agentMemorySubjectWasFromPaths,
  parseAgentMemoryEntry,
  serializeAgentMemoryEntry,
  type AgentMemoryEntry,
} from "../src/index.js";

function first(overrides: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: `agt_${"a".repeat(24)}`,
    workspaceId: null,
    subject: "apps/cli/src/work",
    kind: "decision",
    text: "A lesson on the work files.",
    scope: { paths: ["apps/cli/src/work/a.ts", "apps/cli/src/work/b.ts"], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("who named an agent memory subject (#1381)", () => {
  it("names a subject from paths: their common directory, or the first path's", () => {
    expect(
      agentMemoryPathsSubject(["apps/cli/src/work-words-store.ts", "apps/cli/src/work-room.ts"]),
    ).toBe("apps/cli/src");
    expect(agentMemoryPathsSubject(["apps/cli/src/a.ts", "packages/x/src/b.ts"])).toBe(
      "apps/cli/src",
    );
    expect(agentMemoryPathsSubject(["apps/cli/src/work/", "apps/cli/src/work/a.ts"])).toBe(
      "apps/cli/src/work",
    );
    expect(agentMemoryPathsSubject(["README.md"])).toBe(".");
  });

  it("judges from a first version that only the agent's own record on its paths' subject was Lervo's", () => {
    expect(agentMemorySubjectWasFromPaths(first())).toBe(true);
    // Directory-shaped, but not the subject its paths name: the agent named it.
    expect(
      agentMemorySubjectWasFromPaths(
        first({ subject: "apps/ade", scope: { paths: ["apps/ade/src/**"], actions: [] } }),
      ),
    ).toBe(false);
    expect(agentMemorySubjectWasFromPaths(first({ scope: { paths: [], actions: [] } }))).toBe(
      false,
    );
    for (const origin of ["turn_capture", "observed", "owner_feedback"] as const)
      expect(
        agentMemorySubjectWasFromPaths(first({ source: { ...first().source, origin } })),
        origin,
      ).toBe(false);
    expect(agentMemorySubjectWasFromPaths(first({ level: "repository" }))).toBe(false);
  });

  it("keeps subjectFrom only as paths, and round-trips it", () => {
    expect(agentMemoryEntryProblem(first({ subjectFrom: "paths" }))).toBeNull();
    expect(agentMemoryEntryProblem(first({ subjectFrom: "agent" as unknown as "paths" }))).toMatch(
      /subjectFrom/u,
    );
    const marked = first({ subjectFrom: "paths" });
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(marked))).toEqual(marked);
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(first()))).not.toHaveProperty(
      "subjectFrom",
    );
  });
});

import { describe, expect, it } from "vitest";

import {
  agentMemoryEntryProblem,
  agentMemoryPathsSubject,
  agentMemorySubjectIsKey,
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
  });

  it("names a subject only from directories a key spells, never .changes or the root (pli_cb221ec2)", () => {
    // A release intent sorts first in a commit's files; it names nothing.
    expect(
      agentMemoryPathsSubject([
        ".changes/relint_c7797300f1ecb1f33969ac66.yaml",
        "apps/cli/src/work-learned.ts",
        "packages/repository-knowledge/src/agent-memory-subject.ts",
      ]),
    ).toBe("apps/cli/src");
    expect(
      agentMemoryPathsSubject([
        ".changes/relint_c7797300f1ecb1f33969ac66.yaml",
        "packages/repository-knowledge/src/a.ts",
        "packages/repository-knowledge/test/a.test.ts",
      ]),
    ).toBe("packages/repository-knowledge");
    // A root file is no directory the others leave.
    expect(agentMemoryPathsSubject(["README.md", "apps/x/src/a.ts", "apps/x/test/a.ts"])).toBe(
      "apps/x",
    );
    // A directory no key spells is cut to the part one does.
    expect(agentMemoryPathsSubject(["apps/ade/src/ui/Popover/a.tsx"])).toBe("apps/ade/src/ui");
    expect(agentMemoryPathsSubject([`apps/${"d".repeat(90)}/a.ts`])).toBe("apps");
    for (const paths of [
      ["README.md"],
      ["README.md", "AGENTS.md"],
      ["./"],
      [".changes/a.yaml"],
      [],
    ])
      expect(agentMemoryPathsSubject(paths), paths.join(" ")).toBeNull();
    expect(agentMemorySubjectIsKey("apps/cli/src")).toBe(true);
    for (const subject of [".", ".changes", "", "Apps", "a".repeat(81)])
      expect(agentMemorySubjectIsKey(subject), subject).toBe(false);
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
    // Judged by the name given before pli_cb221ec2: the first path's directory when they share
    // none, a root file included, not the common directory a key spells today.
    const before = { paths: ["apps/x/a.ts", "apps/y/b.ts", "README.md"], actions: [] };
    expect(agentMemorySubjectWasFromPaths(first({ subject: "apps/x", scope: before }))).toBe(true);
    expect(agentMemorySubjectWasFromPaths(first({ subject: "apps", scope: before }))).toBe(false);
  });

  it("keeps subjectFrom only as paths or agent, and round-trips it", () => {
    expect(agentMemoryEntryProblem(first({ subjectFrom: "paths" }))).toBeNull();
    expect(agentMemoryEntryProblem(first({ subjectFrom: "agent" }))).toBeNull();
    expect(agentMemoryEntryProblem(first({ subjectFrom: "owner" as unknown as "paths" }))).toMatch(
      /subjectFrom/u,
    );
    const marked = first({ subjectFrom: "paths" });
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(marked))).toEqual(marked);
    const named = first({ subjectFrom: "agent" });
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(named))).toEqual(named);
    expect(parseAgentMemoryEntry(serializeAgentMemoryEntry(first()))).not.toHaveProperty(
      "subjectFrom",
    );
  });
});

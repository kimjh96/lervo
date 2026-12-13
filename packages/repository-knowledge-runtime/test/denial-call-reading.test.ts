import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { readCallForDenials } from "../src/denial-call-reading.js";

describe("one tool call as the denials read it (ADR-0743, ADR-0808)", () => {
  it("reads the paths a call's fields name, and a shell call's working directory alone", () => {
    expect(
      readCallForDenials(claudeKnowledge, "Write", { file_path: "/o/x", content: "" }, "/r", "/h")
        .facts.namedPaths,
    ).toContain("/o/x");
    // The command text names a path under ~/orca, which no denial reads any more.
    const shell = readCallForDenials(
      claudeKnowledge,
      "Bash",
      { command: "python3 -c \"open('/h/orca/x','w')\"" },
      "/r",
      "/h",
    );
    expect(shell.facts.namedPaths).toEqual(["/r"]);
    expect(shell.classified).toBe(true);
  });

  it("reads a reading that throws as one that failed, never as a clear call", () => {
    const throwing = {
      ...claudeKnowledge,
      toolCalls: () => {
        throw new Error("unreadable");
      },
      namedPaths: () => {
        throw new Error("unreadable");
      },
    } satisfies KnowledgeDeliveryReading;
    expect(readCallForDenials(throwing, "Bash", { command: "true" }, "/r", "/h")).toEqual({
      calls: [],
      classified: false,
      facts: { namedPaths: null },
    });
  });
});

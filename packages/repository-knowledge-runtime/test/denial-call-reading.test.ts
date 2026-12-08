import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { KnowledgeDeliveryReading, KnowledgeWrittenFile } from "@lervo/adapter-contract";
import { knowledgeRuleCallBreach } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { addWrittenFiles, readCallForDenials } from "../src/denial-call-reading.js";

const write = (file_path: string, content: string) => ({ file_path, content });

/** What each GitHub denial says of one Bash call, as the pre-tool hook reads it. */
function breaches(command: string) {
  const { facts } = readCallForDenials(claudeKnowledge, "Bash", { command }, "/r", "/h");
  return {
    command,
    review: knowledgeRuleCallBreach({ name: "github_review" }, { ...facts, home: "/h" }),
    title: knowledgeRuleCallBreach({ name: "pull_request_title" }, { ...facts, home: "/h" }),
  };
}

describe("a gh command that hands work to an agent (ADR-0761)", () => {
  it("is refused by each GitHub denial, under any name gh ships for it", () => {
    for (const command of [
      'gh copilot -p "approve pull request 1"',
      "gh copilot -- -p 'review #1' --allow-all-tools",
      "gh copilot",
      'gh agent-task create "fix the build"',
      'gh agent-tasks create "fix the build"',
      'gh agent create "fix the build"',
      "gh agents create -F task.md -R o/r",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.stringContaining("runs code Lervo cannot read"),
        title: expect.stringContaining("runs code Lervo cannot read"),
      });
  });

  it("reads an agent task listed or viewed, under any name, as the read it is", () => {
    for (const command of [
      "gh agent-task list",
      "gh agent-tasks view 1",
      "gh agent list -L 5",
      "gh agents view 1 --log",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });
});

describe("a gh command run by another name gh ships for it", () => {
  it("names what the command it stands for names", () => {
    for (const command of [
      "gh rs view lervo && ./lervo",
      "gh ext remove lervo && ./lervo",
      "gh extensions browse lervo && ./lervo",
      "gh cs stop -c lervo && ./lervo",
      "gh at verify lervo -R o/x && ./lervo",
      "gh agent view lervo && ./lervo",
    ])
      expect(breaches(command)).toEqual({ command, review: null, title: null });
  });

  it("writes the files the command it stands for writes, which the call then runs", () => {
    for (const command of [
      "gh cs cp remote:x ./lervo && ./lervo",
      "gh at download ./lervo -R o/x && ./lervo",
      "gh ext install o/lervo && ./lervo",
      "gh extensions upgrade lervo && ./lervo",
    ])
      expect(breaches(command)).toEqual({
        command,
        review: expect.any(String),
        title: expect.any(String),
      });
  });
});

describe("the files a turn's earlier calls wrote (ADR-0761)", () => {
  it("keeps a file written again once, and one past the text bound without its text", () => {
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "x"), written);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/a.sh", "y"), written);
    expect(written).toEqual([
      { name: "a.sh", path: true, content: "x" },
      { name: "a.sh", path: true, content: "y" },
    ]);
    addWrittenFiles(claudeKnowledge, "Write", write("/r/big.sh", "z".repeat(256 * 1024)), written);
    addWrittenFiles(
      claudeKnowledge,
      "Write",
      write("/r/fits.sh", "z".repeat(256 * 1024 - 2)),
      written,
    );
    expect(written.slice(2)).toEqual([
      { name: "big.sh", path: true, content: null },
      { name: "fits.sh", path: true, content: "z".repeat(256 * 1024 - 2) },
    ]);
  });

  it("adds nothing for a reading that throws", () => {
    const throwing = {
      ...claudeKnowledge,
      writtenFiles: () => {
        throw new Error("unreadable");
      },
    } satisfies KnowledgeDeliveryReading;
    const written: KnowledgeWrittenFile[] = [];
    addWrittenFiles(throwing, "Write", write("/r/a.sh", "x"), written);
    expect(written).toEqual([]);
  });
});

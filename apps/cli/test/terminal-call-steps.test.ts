import {
  AGENT_MEMORY_WRITTEN_CHARACTERS,
  KNOWLEDGE_ACTION_CHARACTERS,
  knowledgeRuleProfile,
  type DeliverableAgentMemory,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { answerCallSteps } from "../src/terminal-call-steps.js";
import { EMPTY_TERMINAL_KNOWLEDGE_SESSION } from "../src/terminal-knowledge-session.js";

const FILE = "apps/cli/src/work.ts";

/** One lesson of about 570 characters on the file. */
function lesson(index: number): DeliverableAgentMemory {
  return {
    itemId: `memory_${index.toString(16).padStart(24, "0")}`,
    contentHash: `sha256:${index.toString(16).padStart(64, "0")}`,
    version: index,
    entry: {
      schemaVersion: 1,
      agentId: `agt_${"a".repeat(24)}`,
      workspaceId: null,
      subject: `work/lesson-${index}`,
      kind: "result",
      text: "x".repeat(500),
      scope: { paths: [FILE], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: "2026-12-01T10:00:00.000Z",
    },
  };
}

const digest = `sha256:${"0".repeat(64)}`;
const rules = {
  authority: "store" as const,
  emptyHost: false,
  version: 1,
  ruleSetDigest: digest,
  deliverySetDigest: digest,
  acknowledgement: null,
  rules: [],
  unreadable: [],
};
/** A rule for the file that a write waits for, of about `characters` characters. */
function required(characters: number) {
  const ruleId = `rule_${"b".repeat(24)}`;
  const text = [
    "---",
    "lervo:",
    "  durableInstruction:",
    `    ruleId: ${ruleId}`,
    "    weight: required",
    "    scope:",
    "      paths: [apps/cli/**]",
    "---",
    "",
    "# A rule for the file",
    "",
    "z".repeat(characters),
    "",
  ].join("\n");
  return knowledgeRuleProfile(ruleId, text, digest)!;
}
const memory = {
  entries: Array.from({ length: 10 }, (_, index) => lesson(index + 1)),
  states: new Map(),
  handed: new Set<string>(),
};
const call = { kind: "read" as const, paths: [FILE] };
const read = { kind: "read" as const, paths: [FILE] };
const written = { kind: "written" as const, paths: [FILE] };

function answer(
  shell: Parameters<typeof answerCallSteps>[0]["shell"],
  wholeCharacterLimit = 8_000,
  texts: string[] = [],
  held: ReturnType<typeof required>[] = [],
) {
  const said = texts.length;
  answerCallSteps({
    room: { characterLimit: KNOWLEDGE_ACTION_CHARACTERS, wholeCharacterLimit },
    rules: { ...rules, rules: held },
    memory,
    meter: undefined,
    versionLine: "Lervo knowledge v1.",
    shell,
    session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
    texts,
  });
  return texts.slice(said).join("\n\n");
}

const lessons = (text: string) => text.match(/work\/lesson-/gu)?.length ?? 0;

describe("the room of the memory each step brings (ADR-1074)", () => {
  it("gives one call's room to a read", () => {
    const text = answer({
      steps: [{ call, rules: read, memory: read }],
      written: null,
      writtenMemory: null,
    });
    expect(lessons(text)).toBe(2);
    expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
  });

  it("gives more to what a commit takes, and to files a look found", () => {
    const commit = answer({
      steps: [{ call, rules: read, memory: written, ofCommit: true }],
      written: null,
      writtenMemory: null,
    });
    const found = answer({ steps: [], written, writtenMemory: written });
    for (const text of [commit, found]) {
      expect(lessons(text)).toBe(5);
      expect(text.length).toBeLessThanOrEqual(AGENT_MEMORY_WRITTEN_CHARACTERS);
    }
  });

  it("stays within what the provider takes whole, after the texts already said", () => {
    const steps = [{ call, rules: read, memory: written, ofCommit: true as const }];
    const shell = { steps, written: null, writtenMemory: null };
    const said = "y".repeat(1_000);
    const text = answer(shell, 2_500, [said]);
    expect(lessons(text)).toBe(2);
    expect(said.length + "\n\n".length + text.length).toBeLessThanOrEqual(2_500);
    expect(answer(shell, 1_000, [said])).toBe("");
  });

  it("leaves the memory of a step the room its rules did not take", () => {
    const steps = [{ call, rules: read, memory: read }];
    const text = answer({ steps, written: null, writtenMemory: null }, 8_000, [], [required(500)]);
    expect(text).toContain("A rule for the file");
    expect(lessons(text)).toBe(1);
    expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
  });

  it("carries rules alone when the step is denied for them", () => {
    const write = { kind: "write" as const, paths: [FILE] };
    const steps = [{ call: write, rules: write, memory: write }];
    const text = answer({ steps, written: null, writtenMemory: null }, 8_000, [], [required(100)]);
    expect(text).toContain("A rule for the file");
    expect(lessons(text)).toBe(0);
  });
});

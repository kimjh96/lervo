import {
  AGENT_MEMORY_CALL_CHARACTERS,
  KNOWLEDGE_ACTION_CHARACTERS,
  knowledgeRuleProfile,
  type DeliverableAgentMemory,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { answerCallSteps } from "../src/terminal-call-steps.js";
import { EMPTY_TERMINAL_KNOWLEDGE_SESSION } from "../src/terminal-knowledge-session.js";

const FILE = "apps/cli/src/work.ts";

/** One lesson of about 570 characters on the file, or on `paths`. */
function lesson(index: number, paths = [FILE]): DeliverableAgentMemory {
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
      scope: { paths, actions: [] },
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
/** A rule that a write waits for, of about `characters` characters: for some files, or for all. */
function required(characters: number, digit = "b", paths: string | null = "apps/cli/**") {
  const ruleId = `rule_${digit.repeat(24)}`;
  const text = [
    "---",
    "lervo:",
    "  durableInstruction:",
    `    ruleId: ${ruleId}`,
    "    weight: required",
    ...(paths === null ? [] : ["    scope:", `      paths: [${paths}]`]),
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
  entries = memory.entries,
) {
  const said = texts.length;
  answerCallSteps({
    room: { characterLimit: KNOWLEDGE_ACTION_CHARACTERS, wholeCharacterLimit },
    rules: { ...rules, rules: held },
    memory: { ...memory, entries },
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
  const onFolder = Array.from({ length: 10 }, (_, index) => lesson(index + 1, ["apps/cli/src/"]));
  const reading = {
    steps: [{ call, rules: read, memory: read }],
    written: null,
    writtenMemory: null,
  };

  it("gives a call twice its rules' room for lessons on its very file", () => {
    const text = answer(reading);
    expect(lessons(text)).toBe(5);
    expect(text.length).toBeGreaterThan(KNOWLEDGE_ACTION_CHARACTERS);
    expect(text.length).toBeLessThanOrEqual(AGENT_MEMORY_CALL_CHARACTERS);
  });

  it.each([
    [600, []],
    [1_200, []],
    [1_700, [required(500, "b", null), required(500, "c", null)]],
    [2_000, [required(500, "b", null), required(500, "c", null)]],
  ])("keeps a session start's rules and lessons within its room of %i characters", (room, held) => {
    const start = { kind: "session_start" as const };
    const texts: string[] = [];
    // A start has no whole room of its own: what it may take is what its other sections leave.
    const short = memory.entries.map((stored) => ({
      ...stored,
      entry: { ...stored.entry, text: "x".repeat(200) },
    }));
    answerCallSteps({
      room: { characterLimit: room, textCharacterLimit: room },
      rules: { ...rules, rules: held },
      memory: { ...memory, entries: short },
      meter: undefined,
      versionLine: "Lervo knowledge v1.",
      shell: {
        steps: [{ call: start, rules: start, memory: start }],
        written: null,
        writtenMemory: null,
      },
      session: EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      texts,
    });
    const text = texts.join("\n\n");
    expect(lessons(text)).toBeGreaterThan(0);
    expect(text.match(/A rule for the file/gu) ?? []).toHaveLength(held.length);
    expect(text.length).toBeLessThanOrEqual(room);
  });

  it("keeps lessons on a folder above the file to the room of its rules", () => {
    const text = answer(reading, 8_000, [], [], onFolder);
    expect(lessons(text)).toBe(2);
    expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
    const found = answer({ steps: [], written, writtenMemory: written }, 8_000, [], [], onFolder);
    expect(lessons(found)).toBe(5);
  });

  it("takes a step's rules out of the folder lessons' room as well", () => {
    const text = answer(reading, 8_000, [], [required(500)], onFolder);
    expect(text).toContain("A rule for the file");
    expect(lessons(text)).toBe(1);
    expect(text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
  });

  it("gives the same to what a commit takes, and to files a look found", () => {
    const commit = answer({
      steps: [{ call, rules: read, memory: written, ofCommit: true }],
      written: null,
      writtenMemory: null,
    });
    const found = answer({ steps: [], written, writtenMemory: written });
    for (const text of [commit, found]) {
      expect(lessons(text)).toBe(5);
      expect(text.length).toBeLessThanOrEqual(AGENT_MEMORY_CALL_CHARACTERS);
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
    expect(lessons(text)).toBe(4);
    expect(text.length).toBeLessThanOrEqual(AGENT_MEMORY_CALL_CHARACTERS);
  });

  it("carries rules alone when the step is denied for them", () => {
    const write = { kind: "write" as const, paths: [FILE] };
    const steps = [{ call: write, rules: write, memory: write }];
    const text = answer({ steps, written: null, writtenMemory: null }, 8_000, [], [required(100)]);
    expect(text).toContain("A rule for the file");
    expect(lessons(text)).toBe(0);
  });

  it("carries no memory of any step when a later step denies the call", () => {
    const write = { kind: "write" as const, paths: [FILE] };
    const other = { kind: "read" as const, paths: ["docs/a.md"] };
    const steps = [
      { call: other, rules: other, memory: written },
      { call: write, rules: write, memory: null },
    ];
    const text = answer({ steps, written: null, writtenMemory: null }, 8_000, [], [required(100)]);
    expect(text).toContain("A rule for the file");
    expect(lessons(text)).toBe(0);
    // The same steps without the denial bring them.
    expect(lessons(answer({ steps, written: null, writtenMemory: null }))).toBe(5);
  });

  it("gives every step's rules their room before the memory of any step", () => {
    const other = { kind: "read" as const, paths: ["docs/a.md"] };
    const steps = [
      { call: other, rules: other, memory: written },
      { call, rules: read, memory: null },
    ];
    const text = answer(
      { steps, written: null, writtenMemory: null },
      3_000,
      [],
      [required(1_200)],
    );
    expect(text).toContain("z".repeat(1_200));
    expect(lessons(text)).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(3_000);
    // The version line leads the answer once, whichever step's text comes first.
    expect(text.startsWith("Lervo knowledge v1.")).toBe(false);
    expect(text.match(/Lervo knowledge v1\./gu)).toHaveLength(1);
  });

  it("says the version once for the rules of two steps, and leaves out a step that brings nothing", () => {
    const other = { kind: "read" as const, paths: ["docs/a.md"] };
    const none = { kind: "read" as const, paths: ["web/a.ts"] };
    const steps = [other, none, read].map((rules) => ({ call, rules, memory: null }));
    const texts: string[] = [];
    const held = [required(300), required(300, "c", "docs/**")];
    const text = answer({ steps, written: null, writtenMemory: null }, 8_000, texts, held);
    expect(texts).toHaveLength(2);
    expect(text.match(/A rule for the file/gu)).toHaveLength(2);
    expect(text.match(/Lervo knowledge v1\./gu)).toHaveLength(1);
  });

  it("leaves the rules for files already written to the next call when this one is denied", () => {
    const write = { kind: "write" as const, paths: [FILE] };
    const steps = [{ call: write, rules: write, memory: null }];
    const found = { kind: "written" as const, paths: ["docs/a.md"] };
    const held = [required(100), required(100, "c", "docs/**")];
    const text = answer({ steps, written: found, writtenMemory: found }, 8_000, [], held);
    expect(text.match(/A rule for the file/gu)).toHaveLength(1);
  });

  it("counts the lines between two parts of the answer in every room", () => {
    const steps = [{ call, rules: read, memory: written, ofCommit: true as const }];
    const held = [required(100)];
    // One lesson's length of limits passes the point where a lesson just fits.
    for (let limit = 1_600; limit < 2_300; limit += 1)
      expect(
        answer({ steps, written: null, writtenMemory: null }, limit, [], held).length,
      ).toBeLessThanOrEqual(limit);
  });
});

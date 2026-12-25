import { describe, expect, it } from "vitest";

import { settleKnowledgeObservations } from "../src/terminal-knowledge-observation.js";

// ADR-0693: a memory entry is observed only when what was delivered reached the model's context.
const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
const memoryId = `memory_${"a".repeat(24)}`;
const changedId = `memory_${"b".repeat(24)}`;
const subjectId = `memory_${"c".repeat(24)}`;

describe("observing delivered memory (ADR-0693)", () => {
  it("observes an entry's text or subject line as delivered, and leaves a changed one unknown", () => {
    const [settled] = settleKnowledgeObservations({
      prompts: [],
      pending: [
        {
          turnDigest: hash("1"),
          version: 3,
          deliveredAt: "2026-12-22T00:00:00.000Z",
          transcriptOffset: 0,
          rules: [],
          memory: [
            { itemId: memoryId, contentHash: hash("2"), form: "text" },
            { itemId: changedId, contentHash: hash("3"), form: "text" },
            { itemId: subjectId, contentHash: hash("5"), form: "subject" },
          ],
        },
      ],
      now: new Date("2026-12-22T00:01:00.000Z"),
      transcript: {
        end: 100,
        promptContexts: [],
        repliedAt: null,
        answered: new Set(),
        contexts: [
          {
            at: 0,
            text: "From your memory (non-canonical):\n- decision apps/layout: Keep one command per module.\n- commitment review/888 (waiting on ci_completed PR #888)",
          },
        ],
      },
      current: {
        rules: new Map(),
        memory: new Map([
          [
            memoryId,
            {
              contentHash: hash("2"),
              subjectLine: "decision apps/layout",
              text: "Keep one command per module.",
            },
          ],
          [
            changedId,
            {
              contentHash: hash("4"),
              subjectLine: "decision x",
              text: "Keep one command per module.",
            },
          ],
          [
            subjectId,
            { contentHash: hash("5"), subjectLine: "commitment review/888", text: "Merge it." },
          ],
        ]),
      },
    });
    expect(settled).toMatchObject({
      observedMemory: [memoryId, subjectId],
      unknownMemory: [changedId],
      observed: [],
      unknown: [],
    });
  });
});

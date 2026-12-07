import { describe, expect, it } from "vitest";

import {
  measureAgentMemoryCorrections,
  type CorrectedWorkInput,
  type LessonInput,
} from "../src/index.js";

const since = "2026-12-10T00:00:00.000Z";
const until = "2026-12-20T00:00:00.000Z";

function work(
  itemId: string,
  resultAt: string,
  paths: string[] | null,
  correctedAt: string[] = [],
  agentId = "agt_juno",
): CorrectedWorkInput {
  return { itemId, agentId, resultAt, paths, correctedAt };
}

const lesson: LessonInput = {
  memoryId: "memory_store",
  agentId: "agt_juno",
  paths: ["packages/store/**"],
  saidAt: "2026-12-08T00:00:00.000Z",
  firstTextAt: "2026-12-09T00:00:00.000Z",
};

describe("agent memory report corrections (ADR-0726, agent memory performance)", () => {
  it("counts every work whose first result falls in the window, as the baseline does", () => {
    const measured = measureAgentMemoryCorrections({
      works: [
        work("a", "2026-12-11T00:00:00.000Z", ["x.ts"], ["2026-12-12T00:00:00.000Z"]),
        work("b", "2026-12-11T00:00:00.000Z", null),
        // Before the window, after it, and corrected only after it: none of them counts.
        work("c", "2026-12-01T00:00:00.000Z", ["x.ts"], ["2026-12-11T00:00:00.000Z"]),
        work("d", "2026-12-21T00:00:00.000Z", ["x.ts"]),
        work("e", "2026-12-19T00:00:00.000Z", ["x.ts"], ["2026-12-21T00:00:00.000Z"]),
      ],
      lessons: [],
      since,
      until,
    });
    expect(measured.all).toEqual({ works: 3, corrected: 1, share: 1 / 3 });
    // A commit Git could not read is in the baseline but neither with nor without a lesson.
    expect(measured.pathsUnread).toBe(1);
    expect(measured.withoutLesson.works).toBe(2);
  });

  it("splits works by a lesson of their worker on their paths delivered before their result", () => {
    const measured = measureAgentMemoryCorrections({
      works: [
        // Held: same worker, a path in scope, the text delivered before the result.
        work("held", "2026-12-11T00:00:00.000Z", ["packages/store/a.ts"]),
        // Another worker, another path, or a result before the text: no lesson.
        work("other", "2026-12-11T00:00:00.000Z", ["packages/store/a.ts"], [], "agt_noel"),
        work("path", "2026-12-11T00:00:00.000Z", ["apps/cli/a.ts"], ["2026-12-12T00:00:00.000Z"]),
        work("early", "2026-12-10T01:00:00.000Z", ["packages/store/b.ts"]),
      ],
      lessons: [{ ...lesson, firstTextAt: "2026-12-10T12:00:00.000Z" }],
      since,
      until,
    });
    expect(measured.withLesson).toEqual({ works: 1, corrected: 0, share: 0 });
    expect(measured.withoutLesson).toEqual({ works: 3, corrected: 1, share: 1 / 3 });
  });

  it("compares with work on the lesson's paths before it was said, from any time and worker", () => {
    const measured = measureAgentMemoryCorrections({
      works: [
        work("held", "2026-12-11T00:00:00.000Z", ["packages/store/a.ts"]),
        // Before the lesson was said, outside the window, by another worker: counted before.
        work(
          "before",
          "2026-12-01T00:00:00.000Z",
          ["packages/store/b.ts"],
          ["2026-12-02T00:00:00.000Z"],
        ),
        work(
          "noel",
          "2026-12-02T00:00:00.000Z",
          ["packages/store/c.ts"],
          ["2026-12-03T00:00:00.000Z"],
          "agt_noel",
        ),
        // After it was said, or on other paths: not before it.
        work("after", "2026-12-08T12:00:00.000Z", ["packages/store/d.ts"]),
        work("elsewhere", "2026-12-01T00:00:00.000Z", ["apps/cli/a.ts"]),
      ],
      lessons: [lesson],
      since,
      until,
    });
    expect(measured.beforeLesson).toEqual({ works: 2, corrected: 2, share: 1 });
  });

  it("names a correction repeated when the same worker was corrected earlier on a shared path", () => {
    const measured = measureAgentMemoryCorrections({
      works: [
        work("first", "2026-12-01T00:00:00.000Z", ["a.ts"], ["2026-12-02T00:00:00.000Z"]),
        work("again", "2026-12-11T00:00:00.000Z", ["a.ts", "b.ts"], ["2026-12-12T00:00:00.000Z"]),
        // Another worker on the same path, or the same worker on another path: not repeated.
        work(
          "noel",
          "2026-12-11T00:00:00.000Z",
          ["a.ts"],
          ["2026-12-13T00:00:00.000Z"],
          "agt_noel",
        ),
        work("new", "2026-12-11T00:00:00.000Z", ["c.ts"], ["2026-12-13T00:00:00.000Z"]),
        // Corrected after the window: neither counted nor an earlier correction.
        work("late", "2026-12-11T00:00:00.000Z", ["c.ts"], ["2026-12-21T00:00:00.000Z"]),
      ],
      lessons: [],
      since,
      until,
    });
    expect(measured.repeated).toEqual({ corrected: 3, repeated: 1 });
  });
});

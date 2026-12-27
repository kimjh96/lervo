import { afterEach, describe, expect, it, vi } from "vitest";

import { generateFreshnessCandidate } from "../src/freshness-candidate-generation.js";
import {
  EVIDENCE_PAGING_MILLISECONDS,
  processFreshnessFindings,
} from "../src/freshness-finding-work.js";

vi.mock("../src/freshness-candidate-generation.js", () => ({
  generateFreshnessCandidate: vi.fn(),
}));
const generate = vi.mocked(generateFreshnessCandidate);

afterEach(() => {
  generate.mockReset();
});

const sha = (character: string) => `sha256:${character.repeat(64)}`;
const entry = {
  finding: {
    findingDigest: sha("f"),
    documentPath: "docs/guide.md",
    documentHash: sha("d"),
    connectedPathChanges: [],
    references: [],
  },
  priorityClass: "other",
} as never;

/** A clock the test moves forward by `step` milliseconds on every read. */
function clock(step: number) {
  let at = Date.parse("2026-12-05T00:00:00.000Z");
  return () => {
    const now = new Date(at);
    at += step;
    return now;
  };
}

function work(now: () => Date) {
  const state = { evidenceRecovery: {}, budget: { tokensUsed: 0, attempts: 0, verified: 0 } };
  return {
    state,
    run: () =>
      processFreshnessFindings({
        context: {
          // Version 4 writes no maintenance event, so the test needs no event store.
          storage: {
            writableEventSchemaVersion: 4,
            paths: { repositoryRoot: "/repository" },
            artifacts: { put: async () => ({ contentHash: sha("r") }) },
          },
          now,
          signal: new AbortController().signal,
        } as never,
        admitted: [entry],
        candidates: [],
        contents: new Map([["docs/guide.md", Buffer.from("# Guide\n")]]),
        ownershipOf: () => "repository" as never,
        policy: {} as never,
        state: state as never,
        now: new Date("2026-12-05T00:00:00.000Z"),
        autoApply: false,
      }),
  };
}

const deferredPage = (nextCursor: string | null) => ({
  status: "evidence_deferred" as const,
  reason: "freshness_evidence_incomplete" as const,
  receiptHash: sha("e"),
  nextCursor,
});

describe("freshness evidence paging (ADR-0721)", () => {
  it("reads every further evidence page of a finding in the same cycle", async () => {
    generate
      .mockResolvedValueOnce(deferredPage("cursor-1"))
      .mockResolvedValueOnce(deferredPage("cursor-2"))
      .mockResolvedValueOnce(deferredPage("cursor-3"))
      .mockResolvedValueOnce(deferredPage(null));
    const { run } = work(clock(0));
    const result = await run();
    // Before ADR-0721 one cycle read one page, and each page cost a whole new observation.
    expect(generate).toHaveBeenCalledTimes(4);
    expect(generate.mock.calls.map(([request]) => request.evidenceCursor)).toEqual([
      undefined,
      "cursor-1",
      "cursor-2",
      "cursor-3",
    ]);
    expect(Object.values(result.recovery)).toEqual([
      {
        attempts: 4,
        receiptHash: sha("e"),
        nextCursor: null,
        reason: "freshness_evidence_recovery_exhausted",
      },
    ]);
  });

  it("leaves the next page to the next cycle once the paging bound has passed", async () => {
    generate.mockResolvedValue(deferredPage("cursor-next"));
    const { run } = work(clock(EVIDENCE_PAGING_MILLISECONDS / 2));
    const result = await run();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(Object.values(result.recovery)).toEqual([
      expect.objectContaining({ attempts: 2, nextCursor: "cursor-next" }),
    ]);
  });
});

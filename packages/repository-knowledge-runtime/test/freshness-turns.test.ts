import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocumentFreshnessAdmission } from "@lervo/repository-knowledge";

import { generateFreshnessCandidate } from "../src/freshness-candidate-generation.js";
import { freshnessAdmissionUnderHold } from "../src/freshness-debt-state.js";
import { processFreshnessFindings } from "../src/freshness-finding-work.js";
import {
  freshnessTurnsSoFar,
  freshnessTurnTokens,
  recordFreshnessTurn,
} from "../src/freshness-turns.js";

vi.mock("../src/freshness-candidate-generation.js", () => ({
  generateFreshnessCandidate: vi.fn(),
}));
// What a call spent is kept in memory here, so the test needs no repository.
vi.mock("../src/freshness-state-store.js", async (original) => ({
  ...(await original<typeof import("../src/freshness-state-store.js")>()),
  writeFreshnessCycleState: vi.fn(async () => undefined),
}));
/** Far inside and far beyond what a cycle spends on waiting findings. */
const A_FEW_SECONDS = 5_000;
const AN_HOUR = 3_600_000;
const generate = vi.mocked(generateFreshnessCandidate);
afterEach(() => {
  generate.mockReset();
});

type Outcome = Awaited<ReturnType<typeof generateFreshnessCandidate>>;
type WorkInput = Parameters<typeof processFreshnessFindings>[0];

const NOW = new Date("2026-12-28T00:00:00.000Z");
const PER_CANDIDATE = 30_000;
const PER_DAY = 150_000;
const hash = (character: string) => `sha256:${character.repeat(64)}`;

const entry = (documentPath: string) =>
  ({
    finding: {
      findingDigest: `digest of ${documentPath}`,
      documentPath,
      documentHash: hash("d"),
      connectedPathChanges: [],
      references: [],
    },
    priorityClass: "other",
  }) as unknown as WorkInput["admitted"][number];

const deferredEvidence = (nextCursor: string | null = null): Outcome => ({
  status: "evidence_deferred",
  reason: "freshness_evidence_unavailable",
  receiptHash: hash("e"),
  nextCursor,
  gaps: [{ reason: "changed_path_not_readable", path: ".lervo/knowledge" }],
});
const answered = {
  status: "generated",
  candidate: { state: "generated", findingDigest: "answered" },
  tokensObserved: 9_300,
} as unknown as Outcome;

/** One admitted document and two that wait; `answers` says what each document's turn gives. */
function cycle(
  answers: Record<string, Outcome>,
  options: { milliseconds?: number; signal?: AbortSignal; spends?: Record<string, number> } = {},
) {
  let at = NOW.getTime();
  const asked: Array<{ path: string; tokensAvailable: number | undefined }> = [];
  generate.mockImplementation(async (request) => {
    const path = request.entry.finding.documentPath;
    asked.push({ path, tokensAvailable: request.tokensAvailable });
    at += options.milliseconds ?? 0;
    const spent = options.spends?.[path];
    if (spent !== undefined) await request.recordSpend?.(spent);
    return answers[path]!;
  });
  const state = { evidenceRecovery: {}, budget: { tokensUsed: 0, attempts: 0, verified: 0 } };
  const run = () =>
    processFreshnessFindings({
      context: {
        // Version 4 writes no maintenance event, so the test needs no event store.
        storage: {
          writableEventSchemaVersion: 4,
          paths: { repositoryRoot: "/repository" },
          artifacts: { put: async () => ({ contentHash: hash("r") }) },
        },
        now: () => new Date(at),
        signal: options.signal ?? new AbortController().signal,
      } as never,
      admitted: [entry("first.md")],
      standby: [entry("second.md"), entry("third.md")],
      candidates: [],
      contents: new Map(),
      ownershipOf: () => "repository" as never,
      policy: {
        maximumTokensPerCandidate: PER_CANDIDATE,
        maximumTokensPerDay: PER_DAY,
      } as never,
      state: state as never,
      now: NOW,
      autoApply: false,
    });
  return {
    run,
    state: state as WorkInput["state"],
    paths: () => asked.map((item) => item.path),
    asked,
  };
}

describe("the slot of a document that asked nothing (ADR-1070)", () => {
  it("goes to the next waiting document until one asks", async () => {
    const work = cycle({
      "first.md": deferredEvidence(),
      "second.md": deferredEvidence(),
      "third.md": answered,
    });
    expect(await work.run()).toMatchObject({ standbyTaken: 2, candidateCount: 1 });
    expect(work.paths()).toEqual(["first.md", "second.md", "third.md"]);
    expect(Object.keys(work.state.turns ?? {})).toEqual(["third.md"]);
  });

  it("stays with a document that asked, or whose evidence goes on", async () => {
    const asked = cycle({ "first.md": answered });
    expect(await asked.run()).toMatchObject({ standbyTaken: 0, candidateCount: 1 });
    expect(asked.paths()).toEqual(["first.md"]);

    const paging = cycle({ "first.md": deferredEvidence("next") }, { milliseconds: A_FEW_SECONDS });
    expect(await paging.run()).toMatchObject({ standbyTaken: 0 });
    expect(new Set(paging.paths())).toEqual(new Set(["first.md"]));
    expect(paging.state.turns).toBeUndefined();
  });

  it("is not passed on past the time bound or after the run was cancelled", async () => {
    const answers = { "first.md": deferredEvidence(), "second.md": answered };
    const slow = cycle(answers, { milliseconds: AN_HOUR });
    expect(await slow.run()).toMatchObject({ standbyTaken: 0 });
    const cancelled = cycle(answers, { signal: AbortSignal.abort() });
    expect(await cancelled.run()).toMatchObject({ standbyTaken: 0 });
    expect(cancelled.paths()).toEqual(["first.md"]);
  });

  it("keeps the gap in the recovery and counts the turn once the attempts are spent", async () => {
    const work = cycle({ "first.md": deferredEvidence(), "second.md": answered });
    const { recovery } = await work.run();
    expect(Object.values(recovery)).toEqual([
      expect.objectContaining({
        attempts: 1,
        gaps: [{ reason: "changed_path_not_readable", path: ".lervo/knowledge" }],
      }),
    ]);
    expect(work.state.turns).not.toHaveProperty(["first.md"]);

    work.state.evidenceRecovery = recovery;
    work.state.evidenceRecovery = (await work.run()).recovery;
    expect(work.state.turns).toHaveProperty(["first.md"], NOW.toISOString());

    // From then on nothing is read for it, and its slot goes straight to the next document.
    const before = work.paths().length;
    expect(await work.run()).toMatchObject({ standbyTaken: 1 });
    expect(work.paths().slice(before)).toEqual(["second.md"]);
  });

  it("stays with a document whose call spent tokens before its evidence was withheld", async () => {
    const work = cycle(
      { "first.md": deferredEvidence(), "second.md": answered },
      { spends: { "first.md": 9_300 } },
    );
    expect(await work.run()).toMatchObject({ standbyTaken: 0, tokensObserved: 9_300 });
    expect(work.paths()).toEqual(["first.md"]);
  });

  it("gives no turn to a document the provider or the day's budget did not serve", async () => {
    const provider = cycle({
      "first.md": { status: "deferred", reason: "provider_unavailable" } as unknown as Outcome,
    });
    expect(await provider.run()).toMatchObject({ deferred: "provider_unavailable" });
    expect(provider.state.turns).toBeUndefined();

    const unpaid = cycle({
      "first.md": { status: "skipped_for_budget" },
      "second.md": { status: "skipped_for_budget", tokensObserved: 9_300 },
    });
    expect(await unpaid.run()).toMatchObject({ standbyTaken: 1, skippedForBudget: 2 });
    expect(Object.keys(unpaid.state.turns ?? {})).toEqual(["second.md"]);
  });

  it("leaves two requests of the day to the documents that wait", async () => {
    const work = cycle({ "first.md": answered });
    await work.run();
    expect(work.asked[0]!.tokensAvailable).toBe(PER_DAY - 2 * PER_CANDIDATE);
  });
});

describe("what one document may spend and which turns are kept (ADR-1070)", () => {
  const tokens = (available: number, othersWait = true) =>
    freshnessTurnTokens({ available, maximumTokensPerCandidate: PER_CANDIDATE, othersWait });

  it("holds back pages after the first request only while others wait", () => {
    expect(tokens(PER_DAY, false)).toBe(PER_DAY);
    expect(tokens(PER_DAY)).toBe(90_000);
    expect(tokens(70_000)).toBe(PER_CANDIDATE);
    expect(tokens(10_000)).toBe(10_000);
  });

  it("keeps the newest turns within its bound", () => {
    const state: Parameters<typeof recordFreshnessTurn>[0] = {};
    for (let index = 0; index < 600; index += 1)
      recordFreshnessTurn(state, `${index}.md`, new Date(NOW.getTime() + index));
    expect(Object.keys(state.turns!)).toHaveLength(512);
    expect(state.turns).not.toHaveProperty(["87.md"]);
    recordFreshnessTurn(state, "88.md", new Date(NOW.getTime() + 600));
    recordFreshnessTurn(state, "new.md", new Date(NOW.getTime() + 601));
    expect(state.turns).toHaveProperty(["88.md"]);
    expect(state.turns).not.toHaveProperty(["89.md"]);
  });

  it("continues carried pages and a rejected answer that is asked once more", () => {
    const rejected = (findingDigest: string, reasonCode: string) =>
      ({
        candidateId: `candidate of ${findingDigest}`,
        findingDigest,
        state: "rejected",
        hunks: [],
        rejection: { reasonCode, rejectorKind: "cross_check", contestedHunkIds: [] },
      }) as never;
    const { continuing } = freshnessTurnsSoFar(
      { pageAnswers: { carried: {} as never } },
      [rejected("disputed", "cross_check_disagreement"), rejected("refused", "owner_rejected")],
      "2026-12-28",
    );
    expect(continuing).toContain("carried");
    expect(continuing).toContain("disputed");
    expect(continuing).not.toContain("refused");
  });
});

describe("the hold after a day without one verified answer (ADR-0561)", () => {
  it("asks neither an admitted finding nor one that waits for its slot, until the hold ends", () => {
    const admission = {
      admitted: [entry("docs/first.md")],
      standby: [entry("docs/waiting.md")],
      skippedForHold: 0,
    } as unknown as DocumentFreshnessAdmission;
    const until = new Date(NOW.getTime() + AN_HOUR);
    const state = {
      zeroSuccessHold: { since: NOW.toISOString(), until: until.toISOString(), level: 0 },
    } as Parameters<typeof freshnessAdmissionUnderHold>[1];
    expect(freshnessAdmissionUnderHold(admission, state, NOW)).toMatchObject({
      admitted: [],
      standby: [],
      skippedForHold: 1,
    });
    expect(freshnessAdmissionUnderHold(admission, state, until)).toBe(admission);
  });
});

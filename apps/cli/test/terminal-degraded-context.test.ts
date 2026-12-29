import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEGRADED_OWNER_RULES_LINE,
  prepareTerminalBaseContext,
  prepareTerminalBaseParts,
} from "../src/terminal-degraded-context.js";
import { formatDegradedTerminalContext } from "../src/terminal-compact-format.js";
import { TERMINAL_HOOK_BUDGET_MS } from "../src/terminal-hook-budget.js";
import { WORKSTREAM_UNVERIFIED, WorkstreamProblem } from "../src/workstream-problem.js";

const ports = vi.hoisted(() => ({
  policy: vi.fn(),
  instructions: vi.fn(),
  workstream: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@lervo/repository-context", () => ({
  prepareAppliedInstructionContext: ports.instructions,
}));
vi.mock("@lervo/project-storage", async (original) => ({
  ...(await original<typeof import("@lervo/project-storage")>()),
  openProjectStorage: async () => ({ close: ports.close }),
}));
vi.mock("@lervo/repository-knowledge", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge")>()),
  loadRepositoryKnowledgePolicy: ports.policy,
}));
vi.mock("../src/workstream-first-history.js", () => ({
  inspectRecordedWorkstream: ports.workstream,
}));
beforeEach(() => {
  vi.resetAllMocks();
  ports.policy.mockResolvedValue({ publication: { language: "en" } });
  ports.instructions.mockResolvedValue({
    report: { status: "complete", preparedCount: 1 },
    context: "Applied owner rule: preserve the full owner clause.",
  });
  ports.workstream.mockResolvedValue({
    snapshot: { title: "Recorded work", revision: 7, nextActions: ["Do not claim this is fresh"] },
    problem: null,
  });
});
afterEach(() => vi.useRealTimers());

describe("independent compact fallback", () => {
  it("keeps verified local configuration without claiming knowledge or workstream freshness", async () => {
    const context = formatDegradedTerminalContext(
      await prepareTerminalBaseContext("/repository"),
      "repository_snapshot_limit_exceeded",
    );
    expect(context).toContain("AGENTS.md");
    expect(context).toContain("publication.language=en; writingPolicyId=writing_en-human");
    // ADR-0719: a failed prompt hook carries no rule rather than part of them, and says so.
    expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
    expect(context).not.toContain("preserve the full owner clause");
    expect(context).not.toContain("complete clauses prepared");
    expect(ports.instructions).not.toHaveBeenCalled();
    expect(context).toContain("Lervo workstream: Recorded work (revision 7).");
    expect(context).toContain("freshness was not inspected");
    expect(context).not.toContain("Do not claim this is fresh");
    expect(context).not.toContain("Background knowledge convergence is active");
    expect(context).not.toContain("Document freshness:");
    expect(ports.close).toHaveBeenCalledOnce();
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(4096);
  });

  it("omits failed policy and workstream reads and still names the rules it does not carry", async () => {
    ports.policy.mockRejectedValue(new Error("private detail"));
    ports.workstream.mockRejectedValue(new Error("private detail"));
    const context = formatDegradedTerminalContext(
      await prepareTerminalBaseContext("/repository"),
      "knowledge_inspection_failed",
    );
    expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
    expect(context).not.toContain("publication.language=");
    expect(context).not.toContain("Lervo workstream:");
    expect(context).not.toContain("private detail");
  });

  it("names a workstream it cannot verify and still counts as complete", async () => {
    // Such a checkout stays that way until someone repairs it, so waiting for a verified read would
    // leave it without a cached base for as long.
    ports.workstream.mockResolvedValue({
      snapshot: null,
      problem: new WorkstreamProblem("workstream_projection_unrecorded"),
    });
    const { lines, complete } = await prepareTerminalBaseParts(
      "/repository",
      performance.now() + 200,
    );
    expect(complete).toBe(true);
    expect(lines.join("\n")).toContain(
      `workstream_projection_unrecorded: ${WORKSTREAM_UNVERIFIED}`,
    );
    expect(lines.join("\n")).not.toContain("Lervo workstream:");
  });

  it("says that the answer ends with the rules for every reply only when they were read", async () => {
    const ending = { text: "RULES", version: 12, ruleForms: [], fullRules: [] };
    const line = async (read: Promise<typeof ending | null>) =>
      (await prepareTerminalBaseContext("/repository", undefined, undefined, read))[1];
    expect(await line(Promise.resolve(ending))).toContain("in full, as Lervo knowledge v12 has");
    expect(await line(Promise.resolve(null))).toBe(DEGRADED_OWNER_RULES_LINE);
  });

  it("bounds a hung optional read and retains the other base lines", async () => {
    vi.useFakeTimers();
    ports.workstream.mockImplementation(() => new Promise(() => undefined));
    const pending = prepareTerminalBaseContext("/repository");
    await vi.advanceTimersByTimeAsync(TERMINAL_HOOK_BUDGET_MS / 6 + 1);
    const context = formatDegradedTerminalContext(await pending, "hook_deadline_exceeded");
    expect(context).toContain("publication.language=en");
    expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
    expect(context).not.toContain("Lervo workstream:");
  });

  it("caps optional reads at the remaining shared budget", async () => {
    vi.useFakeTimers();
    ports.workstream.mockImplementation(() => new Promise(() => undefined));
    const pending = prepareTerminalBaseContext("/repository", performance.now() + 200);
    await vi.advanceTimersByTimeAsync(201);
    const lines = await pending;
    expect(lines.join("\n")).toContain("publication.language=en");
    expect(lines.join("\n")).not.toContain("Lervo workstream:");
  });

  it("says when a read reached the deadline, and not when one only failed", async () => {
    vi.useFakeTimers();
    ports.workstream.mockImplementation(() => new Promise(() => undefined));
    const pending = prepareTerminalBaseParts("/repository", performance.now() + 200);
    await vi.advanceTimersByTimeAsync(201);
    expect(await pending).toMatchObject({
      abandoned: true,
      failures: [{ part: "workstream", code: "hook_deadline_exceeded" }],
    });
    ports.workstream.mockRejectedValue(new Error("unreadable workstream"));
    expect(await prepareTerminalBaseParts("/repository", performance.now() + 200)).toMatchObject({
      abandoned: false,
      failures: [{ part: "workstream", code: "unexpected_error" }],
    });
  });
});

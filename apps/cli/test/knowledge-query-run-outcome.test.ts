// ADR-0852, section 5 through the real CLI: a query run that fails is recorded once with its own
// code, and a run that answered stays one answered run when its output fails afterwards.
import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import {
  removeTerminalHookRepositories,
  terminalEvents,
  terminalHookRepository,
} from "./terminal-hook-repository-fixture.js";

const selection = vi.hoisted(() => ({ failure: null as Error | null }));

// The selection record runs after the run knows its root and turn, right before the answer.
vi.mock("../src/knowledge-query-turn-selection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/knowledge-query-turn-selection.js")>();
  return {
    ...actual,
    recordKnowledgeQueryTurnSelection: async (
      ...args: Parameters<typeof actual.recordKnowledgeQueryTurnSelection>
    ) => {
      if (selection.failure !== null) throw selection.failure;
      return actual.recordKnowledgeQueryTurnSelection(...args);
    },
  };
});

afterEach(async () => {
  selection.failure = null;
  await removeTerminalHookRepositories();
});

async function query(root: string, stdout: (message: string) => void = () => undefined) {
  const err: string[] = [];
  const code = await runCli(
    ["knowledge", "query", "How do agents use knowledge?", "--root", root],
    {
      cwd: root,
      stdout,
      stderr: (message) => err.push(message),
    },
  );
  return { code, stderr: err.join("") };
}

function withoutSession(): void {
  for (const variable of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"])
    vi.stubEnv(variable, undefined);
}

it("records a run that failed after its arguments were accepted, once, by its own code", async () => {
  withoutSession();
  const root = await terminalHookRepository(28);
  selection.failure = Object.assign(new Error("store held"), { code: "knowledge_store_locked" });
  const run = await query(root);
  expect(run.code).toBe(1);
  expect(run.stderr).not.toContain("could not record");
  const runs = await terminalEvents(root, ["knowledge.query.answered"]);
  expect(runs.map((event) => event.payload)).toEqual([
    expect.objectContaining({
      outcome: "failed",
      sourceCount: 0,
      failureCode: "knowledge_store_locked",
    }),
  ]);
}, 60_000);

it("keeps a run that answered as one run when writing its output fails", async () => {
  withoutSession();
  const root = await terminalHookRepository(28);
  const run = await query(root, () => {
    throw Object.assign(new Error("closed"), { code: "EPIPE" });
  });
  expect(run.code).toBe(1);
  const runs = await terminalEvents(root, ["knowledge.query.answered"]);
  expect(runs).toHaveLength(1);
  expect(runs[0]!.payload.outcome).not.toBe("failed");
}, 60_000);

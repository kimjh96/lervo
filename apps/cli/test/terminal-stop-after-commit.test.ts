import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  applyKnowledgeMigrationPlan,
  applyRepositoryLayoutMigrationPlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import type * as Readings from "../src/terminal-knowledge-lifecycle-readings.js";
import { inspectionScan } from "../src/terminal-knowledge-lifecycle-readings.js";
import type * as Lifecycle from "../src/terminal-lifecycle-inspection.js";
import { inspectTerminalLifecycle } from "../src/terminal-lifecycle-inspection.js";
import {
  removeTerminalHookRepositories,
  terminalEvents,
  terminalHook,
  terminalHookRepository,
} from "./terminal-hook-repository-fixture.js";

vi.mock("../src/terminal-knowledge-lifecycle-readings.js", async (original) => {
  const actual = await original<typeof Readings>();
  return { ...actual, inspectionScan: vi.fn(actual.inspectionScan) };
});
vi.mock("../src/terminal-lifecycle-inspection.js", async (original) => {
  const actual = await original<typeof Lifecycle>();
  return { ...actual, inspectTerminalLifecycle: vi.fn(actual.inspectTerminalLifecycle) };
});

afterEach(removeTerminalHookRepositories);

const turn = { session_id: "stop-after-commit", turn_id: "turn" };

function commit(root: string, message: string): void {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", [...identity, "commit", "-q", "--allow-empty", "-m", message], { cwd: root });
}

/** Writes the generated knowledge of the present files, as a migration does. */
async function settleKnowledge(root: string): Promise<void> {
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  await applyKnowledgeMigrationPlan(plan, new Date(), () => undefined);
}

async function lervo(root: string, args: string[], input: unknown): Promise<void> {
  const errors: string[] = [];
  const code = await runCli(args, {
    cwd: root,
    stdout: () => undefined,
    stderr: (message) => errors.push(message),
    stdin: async () => JSON.stringify(input),
  });
  expect(code, errors.join("")).toBe(0);
}

async function settleLayout(root: string): Promise<void> {
  const plan = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  await applyRepositoryLayoutMigrationPlan({
    plan,
    now: new Date(),
    itemBindings: [...plan.moves, ...plan.userUpdates].map(({ operationId, approvalHash }) => ({
      operationId,
      approvalHash,
    })),
    recordApplied: () => undefined,
  });
}

/** A turn that edited a file, settled its knowledge, and declared it current. */
async function declaredTurn(): Promise<string> {
  const root = await terminalHookRepository(12);
  await settleLayout(root);
  await settleKnowledge(root);
  commit(root, "chore: settled");
  await terminalHook(root, { hook_event_name: "UserPromptSubmit", ...turn, prompt: "Raise it." });
  const [context] = await terminalEvents(root, ["terminal.context.prepared"]);
  await writeFile(resolve(root, "login.ts"), "export const maximum = 128;\n");
  await settleKnowledge(root);
  await lervo(root, ["workstream", "start", "--stdin", "--apply-now", "--json"], {
    schemaVersion: 1,
    title: "Raise it",
    objective: "Raise the limit.",
    status: "active",
    blockers: [],
    nextActions: [],
    references: [],
    pendingApprovals: [],
    pendingDecisions: [],
  });
  const observation = String(context?.payload.observationId);
  const declare = ["terminal", "declare", "--provider", "claude", "--observation", observation];
  await lervo(root, [...declare, "--stdin"], {
    taskMode: "change",
    canonicalizationDisposition: "canonical_sources_current",
    canonicalizationOutcome: {
      schemaVersion: 1,
      kind: "no_durable_change",
      summary: "The edit changes no documented rule.",
      reasonCode: "implementation_only",
      sourcePaths: ["login.ts"],
    },
    knowledgeDisposition: "current",
    deliberationDisposition: "not_requested",
    deliberationId: null,
  });
  return root;
}

it.each([
  ["the work stays uncommitted", () => undefined],
  ["the work is committed", (root: string) => commit(root, "feat: raise it")],
])("ends a declared turn on the gates its declaration found when %s", async (_name, then) => {
  const root = await declaredTurn();
  then(root);
  vi.mocked(inspectionScan).mockClear();
  vi.mocked(inspectTerminalLifecycle).mockClear();
  await terminalHook(root, { hook_event_name: "Stop", ...turn, last_assistant_message: "Done." });
  expect(inspectionScan).not.toHaveBeenCalled();
  const [inspection] = vi.mocked(inspectTerminalLifecycle).mock.results;
  const ended = await (inspection?.value as ReturnType<typeof inspectTerminalLifecycle>);
  expect(ended).toMatchObject({
    status: "current",
    issues: [],
    repositoryChange: { changed: true },
  });
  // Drift was not asked for, which is not the same as none.
  expect(ended).not.toHaveProperty("knowledgeAdvisories");
});

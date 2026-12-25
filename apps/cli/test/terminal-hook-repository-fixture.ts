// A registered repository with Lervo's terminal integration, activated at a writer schema, and
// the CLI calls that run its hooks and read its events.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  applyTerminalIntegrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createTerminalIntegrationPlan,
} from "@lervo/repository-knowledge";
import { expect, vi } from "vitest";

import { runCli } from "../src/main.js";
import { prefetchTerminalPromptContext } from "../src/terminal-knowledge-snapshot.js";

const run = promisify(execFile);
const roots: string[] = [];
const runtimeContent = "#!/usr/bin/env node\nprocess.stdout.write('{}\\n');\n";

/** Removes every repository made since the last call, and the environment it stubbed. */
export async function removeTerminalHookRepositories(): Promise<void> {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });

async function cli(cwd: string, args: string[], stdin?: string): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    cwd,
    stdout: (message) => out.push(message),
    stderr: (message) => err.push(message),
    ...(stdin === undefined ? {} : { stdin: async () => stdin }),
  });
  expect(code, `${args.join(" ")}: ${err.join("")}`).toBe(0);
  return out.join("");
}

/** A registered repository with Lervo's terminal integration whose writer selects `schema`. */
export async function terminalHookRepository(schema: number) {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-settle-")));
  roots.push(base);
  const state = resolve(base, "state");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  // Setup reads the host's installed hooks from the home folder. With the real one, a host that has
  // Lervo installed starts the repository at the newest writer, and `schema` can no longer be set.
  const home = resolve(base, "home");
  await mkdir(home);
  vi.stubEnv("HOME", home);
  const root = resolve(base, "main");
  await git(base, "init", "-q", "--initial-branch", "main", root);
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Agent instructions\n\nUse repository knowledge.\n",
  );
  await writeFile(resolve(root, "login.ts"), "export const maximum = 64;\n");
  await cli(root, ["init"]);
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const terminal = await createTerminalIntegrationPlan(root, runtimeContent);
  await applyTerminalIntegrationPlan({
    plan: terminal,
    runtimeContent,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const refreshed = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  if (refreshed.operations.some((item) => item.action !== "unchanged"))
    await applyKnowledgeMigrationPlan(refreshed, new Date(), () => undefined);
  await git(root, "add", "-A");
  await git(root, "commit", "-q", "-m", "base");
  await cli(root, [
    "repository",
    "register",
    "--root",
    root,
    "--registry",
    resolve(state, "repositories.json"),
    "--write",
    "--json",
  ]);
  const evidence = await cli(root, ["event-contract", "evidence", "--json"]);
  const version = String(schema);
  const planned = JSON.parse(
    await cli(
      root,
      ["event-contract", "activate", "--stdin", "--schema-version", version, "--json"],
      evidence,
    ),
  ) as { planId: string };
  await cli(
    root,
    [
      "event-contract",
      "activate",
      "--stdin",
      "--schema-version",
      version,
      "--apply",
      planned.planId,
      "--json",
    ],
    evidence,
  );
  await prefetchTerminalPromptContext(root);
  return root;
}

/** The repository's events of `types`, oldest first. */
export async function terminalEvents(root: string, types: string[]) {
  const storage = await openProjectStorage(root);
  try {
    return storage.events.list({ types, limit: 1000 });
  } finally {
    await storage.close();
  }
}

/** Runs one Claude terminal hook in `cwd` with `input`, through the CLI. */
export const terminalHook = (
  cwd: string,
  input: Record<string, unknown>,
  handler?: "--knowledge",
) =>
  cli(
    cwd,
    [
      "terminal",
      "hook",
      "--provider",
      "claude",
      "--contract",
      "2",
      ...(handler === undefined ? [] : [handler]),
    ],
    JSON.stringify(input),
  );

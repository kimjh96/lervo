// The repository, writer activation, and migration the knowledge store command tests share: a
// committed checkout with one generated owner rule, and a store that took its rules as migration
// apply does.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { writeKnowledge } from "@lervo/repository-knowledge-runtime";
import { expect } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
/** The policy the migration event this fixture appends names: the fixture's own, not the store's. */
const FIXTURE_POLICY_VERSION = sha256("lervo.test.knowledge-store-command-fixture");
export const STORE_COMMAND_RULE_ID = `rule_${"a".repeat(24)}`;

export function storeCommandIo(root: string, stdin = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => stdin,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { value, stdout, stderr };
}

/**
 * A committed repository with one generated owner rule, `rule_aaa…`, holding `text`, its writer
 * activated at `schema`. Its directory is added to `roots` for the caller to remove.
 */
export async function storeCommandRepository(
  roots: string[],
  text: string,
  schema: 18 | 19 | 20 | 21 = 20,
): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-store-command-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledgecmd01" }));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(resolve(root, `docs/instructions/generated/${STORE_COMMAND_RULE_ID}.md`), text);
  await git("add", "docs");
  await git("commit", "-q", "-m", "fixture");
  const evidence = storeCommandIo(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = storeCommandIo(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--json"],
      plan.value,
    ),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = storeCommandIo(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--apply", planId, "--json"],
      applied.value,
    ),
    applied.stderr.join(""),
  ).toBe(0);
  return root;
}

/** Moves the fixture's authority to the store, as migration apply does, with the given rules. */
export async function migrateRulesToStore(
  root: string,
  rules: Map<string, string>,
  home: string,
): Promise<void> {
  const storage = await openKnowledgeStoreStorage(root, { home });
  try {
    const contents = new Map<string, Uint8Array>();
    const changes = [...rules].map(([itemId, text]) => {
      const bytes = new TextEncoder().encode(text);
      contents.set(sha256(bytes), bytes);
      return { itemId, kind: "owner_rule" as const, contentHash: sha256(bytes) };
    });
    if (changes.length > 0)
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"1".repeat(24)}`,
          origin: "owner",
          baseVersion: 0,
          afterRequestIds: [],
          changes,
        },
        contents,
        writer: "local",
      });
    storage.events.append({
      eventId: "evt_knowledgemigrated01",
      projectId: storage.manifest.projectId,
      runId: "run_knowledgemigrate1",
      sessionId: "ses_knowledgemigrate1",
      type: "knowledge.migration.recorded",
      schemaVersion: 20,
      occurredAt: "2026-11-30T08:00:00.000Z",
      actor: { kind: "system" },
      policyVersion: FIXTURE_POLICY_VERSION,
      payload: {
        projectId: storage.manifest.projectId,
        repositoryId: storage.manifest.projectId,
        planId: `kmp_${"2".repeat(24)}`,
        phase: "applied",
        itemCount: changes.length,
        planDigest: sha256("plan"),
        storeVersion: changes.length > 0 ? 1 : 0,
        occurredAt: "2026-11-30T08:00:00.000Z",
      },
    });
  } finally {
    await storage.close();
  }
}

/**
 * Runs `work` where `git grep` ends 128 and the rest of Git works, as in a partial clone that
 * cannot reach its remote.
 */
export async function whileGitCannotSearch<T>(roots: string[], work: () => Promise<T>): Promise<T> {
  const bin = await mkdtemp(resolve(tmpdir(), "lervo-git-without-grep-"));
  roots.push(bin);
  const { stdout } = await promisify(execFile)("/usr/bin/which", ["git"]);
  await writeFile(
    resolve(bin, "git"),
    `#!/bin/sh\nfor word in "$@"; do [ "$word" = grep ] && exit 128; done\nexec "${stdout.trim()}" "$@"\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    return await work();
  } finally {
    process.env.PATH = path;
  }
}

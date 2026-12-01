import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { knowledgeStoreDirectory, openKnowledgeStoreStorage } from "@lervo/project-storage";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";
import { sha256 } from "@lervo/repository-knowledge";
import { writeKnowledge } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import { EMPTY_KNOWLEDGE_STORE_NOTICE } from "../src/knowledge-store-format.js";
import {
  runKnowledgeAck,
  runKnowledgeRules,
  runKnowledgeSkills,
} from "../src/knowledge-store-command.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
/** This test's Lervo state directory, where ADR-0687 keeps the project's knowledge store. */
let stateDirectory = "";
// The CLI resolves the store through the existing user-state setting, which each test points at
// its own directory; no new setting and no HOME change.
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-store-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
const agentId = `agt_${"c".repeat(24)}`;
const korean =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Use Korean for owner-facing responses.\n\nRespond to the owner in Korean.\n";

function io(root: string, stdin = "") {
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

/** A committed repository with one generated owner rule, its writer activated at `schema`. */
async function repository(schema: 18 | 19 | 20 = 20): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-store-command-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_knowledgecmd01" }));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  await writeFile(resolve(root, `docs/instructions/generated/${ruleId}.md`), korean);
  await git("add", "docs");
  await git("commit", "-q", "-m", "fixture");
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const plan = io(root, evidence.stdout.join(""));
  expect(
    await runEventContractCommand(
      ["activate", "--stdin", "--schema-version", String(schema), "--json"],
      plan.value,
    ),
  ).toBe(0);
  const planId = JSON.parse(plan.stdout.join("")).planId as string;
  const applied = io(root, evidence.stdout.join(""));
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
async function migrate(root: string, rules: Map<string, string>) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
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
      policyVersion: sha256("lervo.knowledge-store.v1"),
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

describe("lervo knowledge rules, skills, and ack (ADR-0687)", () => {
  it("reads the repository's rule files until the repository migrates", async () => {
    const root = await repository();
    const listing = io(root);
    expect(await runKnowledgeRules(["--json"], listing.value), listing.stderr.join("")).toBe(0);
    expect(JSON.parse(listing.stdout.join(""))).toMatchObject({
      authority: "repository",
      version: null,
      rules: [{ ruleId, title: "Use Korean for owner-facing responses." }],
    });
    const shown = io(root);
    expect(await runKnowledgeRules(["show", ruleId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toBe(korean);
    const skills = io(root);
    expect(await runKnowledgeSkills([], skills.value)).toBe(0);
    expect(skills.stdout.join("")).toContain("still files in this repository");
  });

  it("reads the store after migration, with the version, and ignores the stale files", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, "# Use Korean always.\n\nAlways answer in Korean.\n"]]));
    const listing = io(root);
    expect(await runKnowledgeRules([], listing.value)).toBe(0);
    expect(listing.stdout.join("")).toMatch(/^Lervo knowledge v1 \(sha256:[a-f0-9]{64}\)/u);
    expect(listing.stdout.join("")).toContain(`${ruleId}  Use Korean always.`);
    const shown = io(root);
    expect(await runKnowledgeRules(["show", ruleId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toBe("# Use Korean always.\n\nAlways answer in Korean.\n");
  });

  it("keeps the store in the user-state directory, so a second clone of the project reads it", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, korean]]));
    // Another checkout of the same project on this host: no store of its own in its .lervo/state.
    const clone = await repository();
    const listing = io(clone);
    expect(await runKnowledgeRules(["--json"], listing.value), listing.stderr.join("")).toBe(0);
    expect(JSON.parse(listing.stdout.join(""))).toMatchObject({ authority: "store", version: 1 });
    await expect(
      access(resolve(stateDirectory, "knowledge/prj_knowledgecmd01/events.sqlite")),
    ).resolves.toBeUndefined();
  });

  it("resolves the store where the knowledge resident is configured to keep its state", () => {
    // The resident's service sets LERVO_USER_STATE_DIRECTORY to the registry's directory; with no
    // override the CLI's default must be that same directory.
    delete process.env.LERVO_USER_STATE_DIRECTORY;
    expect(knowledgeStoreDirectory("prj_knowledgecmd01")).toBe(
      resolve(dirname(defaultRepositoryRegistryPath({})), "knowledge", "prj_knowledgecmd01"),
    );
  });

  it("says plainly when a migrated store has no owner rule", async () => {
    const root = await repository();
    await migrate(root, new Map());
    const listing = io(root);
    expect(await runKnowledgeRules([], listing.value)).toBe(0);
    expect(listing.stdout.join("")).toContain(EMPTY_KNOWLEDGE_STORE_NOTICE);
  });

  it("acknowledges a version for an agent session and refuses one without an agent", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, "# Rule\n\nText.\n"]]));
    const acknowledged = io(root);
    expect(
      await runKnowledgeAck(["--version", "1", "--applied", ruleId, "--json"], acknowledged.value, {
        LERVO_AGENT_ID: agentId,
        CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e",
      }),
      acknowledged.stderr.join(""),
    ).toBe(0);
    expect(JSON.parse(acknowledged.stdout.join(""))).toMatchObject({ version: 1 });
    const person = io(root);
    expect(await runKnowledgeAck(["--version", "1"], person.value, {})).toBe(1);
    expect(person.stderr.join("")).toContain("Only an agent session acknowledges a version");
    const sessionless = io(root);
    expect(
      await runKnowledgeAck(["--version", "1"], sessionless.value, { LERVO_AGENT_ID: agentId }),
    ).toBe(1);
    expect(sessionless.stderr.join("")).toContain("pass --session");
  });

  it("refuses an acknowledgement before the repository activates writer 20", async () => {
    // Schema 19 is the store's first definition, as 0.76.0 shipped it; records start at 20.
    const root = await repository(19);
    const output = io(root);
    expect(
      await runKnowledgeAck(["--version", "0", "--json"], output.value, {
        LERVO_AGENT_ID: agentId,
        CLAUDE_CODE_SESSION_ID: "session",
      }),
    ).toBe(1);
    expect(output.stdout.join("") + output.stderr.join("")).toContain("knowledge_store_inactive");
  });
});

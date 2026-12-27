// A committed checkout with one generated owner rule, and a store that took its rules as migration
// apply does. The runtime's rule cycle tests share it.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { ActivatableEventSchemaVersion } from "@lervo/event-contract";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import { writeKnowledge } from "../src/index.js";
import { activateEventWriter } from "./knowledge-store-checkout-fixture.js";

const execute = promisify(execFile);
export const STORE_COMMAND_RULE_ID = `rule_${"a".repeat(24)}`;

/**
 * A committed repository with one generated owner rule, `rule_aaa…`, holding `text`, its writer
 * activated at `schema`. Its directory is added to `roots` for the caller to remove.
 */
export async function storeCommandRepository(
  roots: string[],
  text: string,
  schema: ActivatableEventSchemaVersion = 20,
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
  await activateEventWriter(root, schema);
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

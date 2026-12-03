// The store-side undo check of a one-way move (ADR-0708, "Reversibility"): it reads the plan's
// byte-exact backup and the store, and changes neither. Each backed-up file is checked against the
// hash the plan or the backup recorded, and each moved owner rule is compared with its backed-up
// bytes and its current lifecycle state, so an undo can see what to restore and prove nothing was
// lost.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectory, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type KnowledgeRuleState } from "@lervo/repository-knowledge";

import { KnowledgeStoreMigrationError } from "./knowledge-store-migration-context.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { readKnowledgeStore } from "./knowledge-store.js";

/** `ok`: the bytes match their hash. `changed`: they do not. `missing`: no file is there. */
export type KnowledgeBackupFileState = "ok" | "changed" | "missing";

export interface KnowledgeBackupFileCheck {
  path: string;
  contentHash: string;
  state: KnowledgeBackupFileState;
}

/**
 * A moved owner rule now: `text` compares the store's bytes with the backed-up bytes (`removed`
 * when the store no longer holds the rule), and `state` is its lifecycle state, null when removed.
 */
export interface KnowledgeMovedRuleCheck {
  ruleId: string;
  path: string;
  title: string | null;
  text: "unchanged" | "changed" | "removed";
  state: KnowledgeRuleState | null;
}

export interface KnowledgeStoreBackupCheck {
  planId: string;
  directory: string;
  /** False when the backup has no readable manifest, so no file can be trusted to be whole. */
  manifestPresent: boolean;
  files: KnowledgeBackupFileCheck[];
  rules: KnowledgeMovedRuleCheck[];
}

async function fileState(path: string, contentHash: string): Promise<KnowledgeBackupFileState> {
  const bytes = await readFile(path).catch(() => null);
  if (bytes === null) return "missing";
  return sha256(new Uint8Array(bytes)) === contentHash ? "ok" : "changed";
}

async function readManifest(
  directory: string,
): Promise<{ path: string; contentHash: string }[] | null> {
  const text = await readFile(join(directory, "manifest.json"), "utf8").catch(() => null);
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return Array.isArray(parsed)
    ? parsed.filter(
        (entry): entry is { path: string; contentHash: string } =>
          typeof (entry as { path?: unknown }).path === "string" &&
          typeof (entry as { contentHash?: unknown }).contentHash === "string",
      )
    : null;
}

/**
 * Checks plan `planId`'s backup and its moved owner rules. Every planned item is checked against
 * the plan's own hash, so a backup manifest that was rewritten cannot hide a changed file; a
 * companion, such as a skill link, is checked against the hash the backup recorded.
 */
export async function checkKnowledgeStoreMigrationBackup(
  storage: KnowledgeStoreStorage,
  input: { planId: string; home?: string },
): Promise<KnowledgeStoreBackupCheck> {
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(input.planId);
  if (record === undefined)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_plan_unknown",
      `This store has no migration plan ${input.planId}.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  const directory = join(
    knowledgeStoreDirectory(storage.manifest.projectId, input.home),
    "backups",
    input.planId,
  );
  const manifest = await readManifest(directory);
  const planned = new Map(plan.items.map((item) => [item.path, item.contentHash]));
  const companions = (manifest ?? []).filter((entry) => !planned.has(entry.path));
  const files = await Promise.all(
    [...planned, ...companions.map((entry) => [entry.path, entry.contentHash] as const)].map(
      async ([path, contentHash]) => ({
        path,
        contentHash,
        state: await fileState(join(directory, "files", path), contentHash),
      }),
    ),
  );
  const rules = await Promise.all(
    plan.items
      .filter((item) => item.kind === "owner_rule")
      .map(async (item): Promise<KnowledgeMovedRuleCheck> => {
        const stored = ledger.items.get(item.itemId);
        if (stored === undefined || stored.kind !== "owner_rule")
          return {
            ruleId: item.itemId,
            path: item.path,
            title: item.title,
            text: "removed",
            state: null,
          };
        const profile = await readKnowledgeRuleProfile(storage, ledger, item.itemId);
        return {
          ruleId: item.itemId,
          path: item.path,
          title: item.title,
          text: stored.contentHash === item.contentHash ? "unchanged" : "changed",
          state: profile.state,
        };
      }),
  );
  return {
    planId: input.planId,
    directory,
    manifestPresent: manifest !== null,
    files,
    rules,
  };
}

/** Whether the backup holds every file whole; the rules' state is reported, never failed. */
export function knowledgeStoreBackupWhole(check: KnowledgeStoreBackupCheck): boolean {
  return check.manifestPresent && check.files.every((file) => file.state === "ok");
}

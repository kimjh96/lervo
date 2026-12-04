// The text half of a one-way move's undo (ADR-0708, "Reversibility"): a moved owner rule whose
// text a later statement changed gets its backed-up bytes back, as an owner statement through the
// owner writer, so its profile and events are recorded as for any statement. It runs only on a
// backup the check finds whole, and writes the backed-up bytes exactly.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import {
  checkKnowledgeStoreMigrationBackup,
  knowledgeStoreBackupWhole,
} from "./knowledge-store-migration-backup-check.js";
import { readKnowledgeStoreMigrationBackup } from "./knowledge-store-migration-records.js";
import type { KnowledgeRuleRestorer } from "./knowledge-rule-changes.js";
import { writeOwnerKnowledgeRule } from "./knowledge-owner-writes.js";
import { KnowledgeStoreError, readKnowledgeStore } from "./knowledge-store.js";

/**
 * Writes moved owner rule `ruleId`'s backed-up text from plan `planId` again. Returns null when the
 * store already holds those bytes. Refuses, and changes nothing, when the backup is not whole or
 * the plan did not move the rule. The restorer names who asked: the owner at a terminal, or Lervo
 * with the owner turn that asked for it as evidence, which names the statement.
 */
export async function restoreKnowledgeRuleTextFromBackup(
  storage: KnowledgeStoreStorage,
  input: {
    ruleId: string;
    planId: string;
    restorer: KnowledgeRuleRestorer;
    home?: string;
    now?: Date;
  },
): Promise<{ version: number } | null> {
  const check = await checkKnowledgeStoreMigrationBackup(storage, {
    planId: input.planId,
    ...(input.home === undefined ? {} : { home: input.home }),
  });
  if (!knowledgeStoreBackupWhole(check))
    throw new KnowledgeStoreError(
      "knowledge_rule_change_refused",
      `The backup of plan ${input.planId} is not whole; run lervo knowledge store status --plan ${input.planId} --backup. Nothing was changed.`,
    );
  const moved = check.rules.find((rule) => rule.ruleId === input.ruleId);
  if (moved === undefined)
    throw new KnowledgeStoreError(
      "knowledge_rule_missing",
      `Plan ${input.planId} did not move owner rule ${input.ruleId}. Nothing was changed.`,
    );
  const backedUp = (
    await readKnowledgeStoreMigrationBackup({
      projectId: storage.manifest.projectId,
      planId: input.planId,
      ...(input.home === undefined ? {} : { home: input.home }),
    })
  ).find((file) => file.path === moved.path)!;
  // The store version and the text being replaced name this undo, so undoing a later
  // restatement, even one in the same words, is a new request, while a retry of the same undo,
  // with nothing changed since, is the same one.
  const ledger = readKnowledgeStore(storage);
  const replaced = ledger.items.get(input.ruleId)?.contentHash ?? null;
  if (replaced === backedUp.contentHash) return null;
  // A byte-order mark is kept, so the text the writer encodes is the backed-up bytes exactly.
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(backedUp.bytes);
  const asked =
    input.restorer.by === "owner" ? "owner" : [...input.restorer.evidenceRefs].sort().join(",");
  const decision = await writeOwnerKnowledgeRule(storage, {
    statementId: `backup:${input.planId}:${sha256(new TextEncoder().encode(`${asked}\n${replaced ?? "absent"}\n${ledger.version}`))}`,
    ruleId: input.ruleId,
    text,
    supersedes: [],
    whileStoreAuthority: true,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (readKnowledgeStore(storage).items.get(input.ruleId)?.contentHash !== backedUp.contentHash)
    throw new KnowledgeStoreError(
      "knowledge_content_invalid",
      `Owner rule ${input.ruleId} was not stored with its backed-up bytes (${decision.outcome}).`,
    );
  return decision.outcome === "publish" || decision.outcome === "already_applied"
    ? { version: decision.version }
    : null;
}

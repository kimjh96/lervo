// Reads the instruction-capture surfaces attention and the compact prompt lines project.
import {
  listDurableInstructionCandidates,
  listGeneratedDurableInstructions,
} from "@lervo/repository-knowledge";
import {
  divergedCitedRules,
  generatedInstructionCapacity,
  INSTRUCTION_FOLDER_FULL_CODE,
  instructionCandidateApplyAuthority,
  readHeldCaptures,
  readInstructionApplyFailures,
  readInstructionCaptureState,
  readLongOwnerTurns,
  readUnreadOwnerTurns,
  readUnreadTerminalTexts,
} from "@lervo/repository-knowledge-runtime";

import type { InstructionCaptureAttentionInput } from "./instruction-capture-attention.js";
import { readDroppedOwnerWords } from "./owner-words-held.js";
import { storeAppliedRules } from "./store-owner-rules.js";
import { UNREAD_COUNT_UNREADABLE } from "./unread-owner-turns-attention.js";

/** The applied rules: the store's under store authority, else the rule folder's. */
async function appliedRules(root: string) {
  const stored = await storeAppliedRules(root);
  if (stored !== null) return { ...stored, inStore: true };
  // A folder that cannot be read lists none, as before; only the store's failure is said.
  return {
    ...(await listGeneratedDurableInstructions(root).catch(() => ({ rules: [], totalCount: 0 }))),
    inStore: false,
  };
}

/**
 * Reads the capture surfaces; an unreadable source contributes nothing rather than failing, except
 * the count of messages left unread, which is then shown as unknown.
 */
export async function readInstructionCaptureAttention(
  root: string,
): Promise<InstructionCaptureAttentionInput> {
  const now = new Date();
  const [candidates, state, held, applied, authority, applyFailures, terminalTexts, droppedWords] =
    await Promise.all([
      listDurableInstructionCandidates(root).catch(() => []),
      readInstructionCaptureState(root).catch(() => null),
      readHeldCaptures(root).catch(() => []),
      appliedRules(root).catch(() => ({
        rules: [],
        totalCount: 0,
        inStore: true,
        unreadable: true,
      })),
      instructionCandidateApplyAuthority(root).catch(() => ({ status: "single_host" as const })),
      readInstructionApplyFailures(root),
      readUnreadTerminalTexts(root, now).catch(() => null),
      readDroppedOwnerWords(root, now).catch(() => null),
    ]);
  const citedDiverged = await divergedCitedRules(root).catch(() => []);
  const longTurns = await readLongOwnerTurns(root, now).catch(() => null);
  const unreadTurns = await readUnreadOwnerTurns(root, now).catch(
    (): typeof UNREAD_COUNT_UNREADABLE => UNREAD_COUNT_UNREADABLE,
  );
  const full = [...applyFailures.values()].some(
    (failure) => failure.code === INSTRUCTION_FOLDER_FULL_CODE,
  );
  const capacity = full
    ? await generatedInstructionCapacity(root).catch(() => undefined)
    : undefined;
  return {
    candidates,
    held,
    applied,
    ...(authority.status === "owner_elsewhere"
      ? { applyElsewhere: { holderLabel: authority.holderLabel } }
      : {}),
    authorityBlocked: state?.authorityBlocked ?? null,
    terminalTexts,
    droppedWords,
    longTurns,
    unreadTurns,
    ...(applyFailures.size === 0 ? {} : { applyFailures }),
    ...(capacity === undefined ? {} : { capacity }),
    ...(citedDiverged.length === 0 ? {} : { citedDiverged }),
  };
}

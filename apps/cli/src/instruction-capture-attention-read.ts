// Reads the instruction-capture surfaces attention and the compact prompt lines project.
import {
  listDurableInstructionCandidates,
  listGeneratedDurableInstructions,
} from "@lervo/repository-knowledge";
import {
  captureContentWaits,
  CONVERGENCE_OWNER_HOST_INVALID,
  divergedCitedRules,
  generatedInstructionCapacity,
  INSTRUCTION_FOLDER_FULL_CODE,
  instructionCandidateApplyAuthority,
  heldCaptures,
  readHeldRules,
  readQueuedInstructionCaptures,
  readInstructionApplyFailures,
  readInstructionCaptureState,
  readLongOwnerTurns,
  readUnreadOwnerTurns,
  readUnreadTerminalTexts,
  type InstructionApplyFailure,
} from "@lervo/repository-knowledge-runtime";

import type { CaptureSourceName, UnreadCaptureSource } from "./capture-source-attention.js";
import type { InstructionCaptureAttentionInput } from "./instruction-capture-attention.js";
import { readDroppedOwnerWords } from "./owner-words-held.js";
import { storeAppliedRules, StoreOwnerRulesUnavailable } from "./store-owner-rules.js";
import { failureCode } from "./work-save-failures.js";
import { UNREAD_COUNT_UNREADABLE } from "./unread-owner-turns-attention.js";

/** The sources of one report that did not read, collected while the others go on. */
class SourceReads {
  readonly unread: UnreadCaptureSource[] = [];

  /** What the source says, or `otherwise` with the source named as unread. */
  async read<Read, Otherwise>(
    source: CaptureSourceName,
    reading: () => Promise<Read>,
    otherwise: Otherwise,
  ): Promise<Read | Otherwise> {
    try {
      return await reading();
    } catch (error) {
      this.unread.push({ source, records: null, cause: failureCode(error) });
      return otherwise;
    }
  }

  /** Names a source that read but for some of its records, with each cause those failed with. */
  partly(
    source: CaptureSourceName,
    records: number,
    causes: readonly (string | null)[] = [],
  ): void {
    if (records === 0) return;
    const known = [...new Set(causes)].filter((cause) => cause !== null).sort();
    this.unread.push({ source, records, cause: known.length === 0 ? null : known.join(", ") });
  }
}

/** The applied rules: the store's under store authority, else the rule folder's. */
async function appliedRules(root: string, sources: SourceReads) {
  const none = { rules: [], totalCount: 0, unreadable: true };
  let stored: Awaited<ReturnType<typeof storeAppliedRules>>;
  try {
    stored = await storeAppliedRules(root);
  } catch (error) {
    const cause = error instanceof StoreOwnerRulesUnavailable ? error.reason : failureCode(error);
    sources.unread.push({ source: "ruleStore", records: null, cause });
    return { ...none, inStore: true };
  }
  if (stored !== null) return { ...stored, inStore: true };
  const listed = await sources.read(
    "appliedRules",
    () => listGeneratedDurableInstructions(root),
    null,
  );
  if (listed === null) return { ...none, inStore: false };
  sources.partly("appliedRules", listed.unreadCount);
  return { rules: listed.rules, totalCount: listed.totalCount, inStore: false };
}

/** What capture holds, from each of its three sources that reads. */
async function heldBySource(root: string, sources: SourceReads) {
  const [state, rules, queue] = await Promise.all([
    sources.read("state", () => readInstructionCaptureState(root), null),
    sources.read("heldRules", () => readHeldRules(root), { rules: [], unread: [] }),
    sources.read("queue", () => readQueuedInstructionCaptures(root), { captures: [], unread: [] }),
  ]);
  sources.partly("heldRules", rules.unread.length);
  sources.partly("queue", queue.unread.length);
  return {
    held: heldCaptures(state?.held ?? [], rules.rules, queue.captures),
    authorityBlocked: state?.authorityBlocked ?? null,
    contentWaits: captureContentWaits(queue.captures),
  };
}

/** Where stored rules are applied: a host whose own file does not read applies none. */
async function applyAuthority(
  root: string,
  sources: SourceReads,
): Promise<Pick<InstructionCaptureAttentionInput, "applyElsewhere">> {
  const authority = await instructionCandidateApplyAuthority(root);
  if (authority.status !== "owner_elsewhere") return {};
  if (authority.reason === CONVERGENCE_OWNER_HOST_INVALID)
    sources.unread.push({ source: "applyHost", records: null, cause: null });
  return { applyElsewhere: { holderLabel: authority.holderLabel } };
}

/**
 * Reads the capture surfaces. One that is there and does not read is named in `unreadSources` and
 * hides none of the others; one that is not there holds nothing.
 */
export async function readInstructionCaptureAttention(
  root: string,
): Promise<InstructionCaptureAttentionInput> {
  const now = new Date();
  const sources = new SourceReads();
  const [
    candidates,
    { held, authorityBlocked, contentWaits },
    applied,
    authority,
    applyFailures,
    terminalTexts,
    droppedWords,
  ] = await Promise.all([
    sources.read("candidates", () => listDurableInstructionCandidates(root), []),
    heldBySource(root, sources),
    appliedRules(root, sources),
    applyAuthority(root, sources),
    sources.read(
      "applyFailures",
      () => readInstructionApplyFailures(root),
      new Map<string, InstructionApplyFailure>(),
    ),
    sources.read("terminalTexts", () => readUnreadTerminalTexts(root, now), null),
    sources.read("droppedWords", () => readDroppedOwnerWords(root, now), null),
  ]);
  const cited = await sources.read("citedRules", () => divergedCitedRules(root), {
    rules: [],
    unread: [],
  });
  sources.partly(
    "citedRules",
    cited.unread.length,
    cited.unread.map(({ cause }) => cause),
  );
  const longTurns = await sources.read("longTurns", () => readLongOwnerTurns(root, now), null);
  const unreadTurns = await readUnreadOwnerTurns(root, now).catch(
    (): typeof UNREAD_COUNT_UNREADABLE => UNREAD_COUNT_UNREADABLE,
  );
  const full = [...applyFailures.values()].some(
    (failure) => failure.code === INSTRUCTION_FOLDER_FULL_CODE,
  );
  const capacity = full
    ? await sources.read("capacity", () => generatedInstructionCapacity(root), undefined)
    : undefined;
  return {
    candidates,
    held,
    applied,
    ...authority,
    authorityBlocked,
    contentWaits,
    terminalTexts,
    droppedWords,
    longTurns,
    unreadTurns,
    unreadSources: sources.unread,
    ...(applyFailures.size === 0 ? {} : { applyFailures }),
    ...(capacity === undefined ? {} : { capacity }),
    ...(cited.rules.length === 0 ? {} : { citedDiverged: cited.rules }),
  };
}

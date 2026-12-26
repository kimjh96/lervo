// Names each source of the owner-rule capture report that is there and does not read. The rest of
// the report still shows; what the source holds is unknown, never none.
import type {
  InstructionCaptureSourceCodeV1,
  InstructionCaptureSourceUnreadableAttentionItemV1,
} from "@lervo/application-contract";
import {
  DURABLE_INSTRUCTION_CANDIDATE_ROOT,
  GENERATED_DURABLE_INSTRUCTION_DIRECTORY,
} from "@lervo/repository-knowledge";
import {
  CONVERGENCE_OWNER_HOST_PATH,
  HELD_RULES_ROOT,
  INSTRUCTION_APPLY_FAILURES_PATH,
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  INSTRUCTION_CAPTURE_STATE_PATH,
  LONG_OWNER_TURNS_PATH,
  RULE_SOURCE_ROOT,
  TERMINAL_TEXTS_PATH,
} from "@lervo/repository-knowledge-runtime";

import { boundedAttentionLine } from "./attention-line.js";
import {
  captureRecordsUnreadText,
  captureSourcesUnreadLine,
  captureSourceStepText,
  captureSourceUnreadText,
  unreadRecordsText,
} from "./capture-source-attention-text.js";
import { heldOwnerWordsPath } from "./owner-words-held.js";

interface CaptureSource {
  readonly code: InstructionCaptureSourceCodeV1;
  readonly path: () => string | null;
}

const at = (path: string) => () => path;

/** The sources in the order the report lists them. */
const CAPTURE_SOURCES = {
  candidates: {
    code: "instruction_candidates_unreadable",
    path: at(DURABLE_INSTRUCTION_CANDIDATE_ROOT),
  },
  state: {
    code: "instruction_capture_state_unreadable",
    path: at(INSTRUCTION_CAPTURE_STATE_PATH),
  },
  heldRules: {
    code: "held_owner_rules_unreadable",
    path: at(HELD_RULES_ROOT),
  },
  queue: {
    code: "instruction_capture_queue_unreadable",
    path: at(INSTRUCTION_CAPTURE_QUEUE_ROOT),
  },
  appliedRules: {
    code: "applied_owner_rules_unreadable",
    path: at(GENERATED_DURABLE_INSTRUCTION_DIRECTORY),
  },
  ruleStore: {
    code: "owner_rule_store_unreadable",
    path: () => null,
  },
  applyHost: {
    code: "rule_apply_authority_unreadable",
    path: at(CONVERGENCE_OWNER_HOST_PATH),
  },
  applyFailures: {
    code: "instruction_apply_failures_unreadable",
    path: at(INSTRUCTION_APPLY_FAILURES_PATH),
  },
  capacity: {
    code: "owner_rule_folder_capacity_unreadable",
    path: at(GENERATED_DURABLE_INSTRUCTION_DIRECTORY),
  },
  terminalTexts: {
    code: "terminal_texts_unreadable",
    path: at(TERMINAL_TEXTS_PATH),
  },
  droppedWords: {
    code: "dropped_owner_words_unreadable",
    path: () => heldOwnerWordsPath(),
  },
  longTurns: {
    code: "long_owner_turns_unreadable",
    path: at(LONG_OWNER_TURNS_PATH),
  },
  citedRules: {
    code: "rule_sources_unreadable",
    path: at(RULE_SOURCE_ROOT),
  },
} as const satisfies Record<string, CaptureSource>;

export type CaptureSourceName = keyof typeof CAPTURE_SOURCES;

/** One source that did not read, or some of whose records did not. */
export interface UnreadCaptureSource {
  readonly source: CaptureSourceName;
  /** How many records did not read while the rest did; null when nothing could be read. */
  readonly records: number | null;
  /** Each code the read failed with, separated by commas; null when it gave none. */
  readonly cause: string | null;
}

const ORDER = Object.keys(CAPTURE_SOURCES) as CaptureSourceName[];

const inOrder = (unread: readonly UnreadCaptureSource[]) =>
  [...unread].sort((left, right) => ORDER.indexOf(left.source) - ORDER.indexOf(right.source));

function instructionOf({ source, records, cause }: UnreadCaptureSource): string {
  const { code, path } = CAPTURE_SOURCES[source];
  const place = { code, path: path(), cause };
  return boundedAttentionLine(
    records === null ? captureSourceUnreadText(place) : captureRecordsUnreadText(place, records),
  );
}

/** One item per source, in the table's order; nothing waits on the owner. */
export function captureSourceAttentionItems(
  unread: readonly UnreadCaptureSource[],
): InstructionCaptureSourceUnreadableAttentionItemV1[] {
  return inOrder(unread).map((entry) => {
    const { code, path } = CAPTURE_SOURCES[entry.source];
    return {
      schemaVersion: 1,
      kind: "instruction_capture_source_unreadable",
      itemId: `instruction_capture_source_unreadable:${code}`,
      state: "observed",
      code,
      path: path(),
      cause: entry.cause,
      unreadRecords: entry.records,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: instructionOf(entry),
    };
  });
}

/** The compact prompt's one line for all of them, or none. */
export function captureSourceCompactLines(unread: readonly UnreadCaptureSource[]): string[] {
  if (unread.length === 0) return [];
  const codes = inOrder(unread).map(({ source }) => CAPTURE_SOURCES[source].code);
  return [boundedAttentionLine(captureSourcesUnreadLine(codes))];
}

export function captureSourceDescription(
  item: InstructionCaptureSourceUnreadableAttentionItemV1,
): string {
  return [
    item.code,
    ...(item.path === null ? [] : [item.path]),
    unreadRecordsText(item.unreadRecords),
    ...(item.cause === null ? [] : [item.cause]),
  ].join(" · ");
}

/** An agent looks at the file; the next report reads it again. */
export function captureSourceStep(item: InstructionCaptureSourceUnreadableAttentionItemV1) {
  return {
    actor: "working agent",
    waitingSince: null,
    recommendation: captureSourceStepText(item.path),
  };
}

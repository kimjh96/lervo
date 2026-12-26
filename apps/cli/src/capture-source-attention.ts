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
import { heldOwnerWordsPath } from "./owner-words-held.js";

interface CaptureSource {
  readonly code: InstructionCaptureSourceCodeV1;
  readonly path: () => string | null;
  /** What nobody can tell while the source does not read. */
  readonly unknown: string;
}

const at = (path: string) => () => path;

/** The sources in the order the report lists them. */
const CAPTURE_SOURCES = {
  candidates: {
    code: "instruction_candidates_unreadable",
    path: at(DURABLE_INSTRUCTION_CANDIDATE_ROOT),
    unknown: "which stored owner rules wait to be applied",
  },
  state: {
    code: "instruction_capture_state_unreadable",
    path: at(INSTRUCTION_CAPTURE_STATE_PATH),
    unknown:
      "which decisions and rejected rules are held, and whether messages wait for a delegation",
  },
  heldRules: {
    code: "held_owner_rules_unreadable",
    path: at(HELD_RULES_ROOT),
    unknown: "which submitted rules are held because the owner's words did not confirm them",
  },
  queue: {
    code: "instruction_capture_queue_unreadable",
    path: at(INSTRUCTION_CAPTURE_QUEUE_ROOT),
    unknown: "which submitted rules wait in the queue",
  },
  appliedRules: {
    code: "applied_owner_rules_unreadable",
    path: at(GENERATED_DURABLE_INSTRUCTION_DIRECTORY),
    unknown: "which owner rules are in force",
  },
  ruleStore: {
    code: "owner_rule_store_unreadable",
    path: () => null,
    unknown: "which owner rules the Lervo store holds in force",
  },
  applyHost: {
    code: "rule_apply_authority_unreadable",
    path: at(CONVERGENCE_OWNER_HOST_PATH),
    unknown: "whether this host may apply owner rules, so it applies none",
  },
  applyFailures: {
    code: "instruction_apply_failures_unreadable",
    path: at(INSTRUCTION_APPLY_FAILURES_PATH),
    unknown: "which owner rules failed to apply, and why",
  },
  capacity: {
    code: "owner_rule_folder_capacity_unreadable",
    path: at(GENERATED_DURABLE_INSTRUCTION_DIRECTORY),
    unknown: "how many rules the full owner-rule folder holds and may hold",
  },
  terminalTexts: {
    code: "terminal_texts_unreadable",
    path: at(TERMINAL_TEXTS_PATH),
    unknown: "how many texts given in a terminal were read for no rule",
  },
  droppedWords: {
    code: "dropped_owner_words_unreadable",
    path: () => heldOwnerWordsPath(),
    unknown: "how many of the owner's messages were given up before their agent got them",
  },
  longTurns: {
    code: "long_owner_turns_unreadable",
    path: at(LONG_OWNER_TURNS_PATH),
    unknown: "how many of the owner's messages were too long to keep or to read for rules",
  },
  citedRules: {
    code: "rule_sources_unreadable",
    path: at(RULE_SOURCE_ROOT),
    unknown: "which owner rules no longer say what the sections they cite say",
  },
} as const satisfies Record<string, CaptureSource>;

export type CaptureSourceName = keyof typeof CAPTURE_SOURCES;

/** One source that did not read, or some of whose records did not. */
export interface UnreadCaptureSource {
  readonly source: CaptureSourceName;
  /** How many records did not read while the rest did; null when nothing could be read. */
  readonly records: number | null;
  /** The code the read failed with; null when it gave none. */
  readonly cause: string | null;
}

const ORDER = Object.keys(CAPTURE_SOURCES) as CaptureSourceName[];

const inOrder = (unread: readonly UnreadCaptureSource[]) =>
  [...unread].sort((left, right) => ORDER.indexOf(left.source) - ORDER.indexOf(right.source));

function instructionOf({ source, records, cause }: UnreadCaptureSource): string {
  const { code, path, unknown } = CAPTURE_SOURCES[source];
  const where = path();
  const what = where ?? "the Lervo knowledge store";
  const failed = cause === null ? "" : ` (${cause})`;
  const next =
    where === null
      ? "Run lervo knowledge rules to try the store again; it names what is wrong."
      : `Make ${where} readable for your user; the next report reads it again.`;
  return boundedAttentionLine(
    records === null
      ? `${code}: Lervo could not read ${what}${failed}, so it is unknown ${unknown}. ${next}`
      : `${code}: Lervo could not read ${records} of the records in ${what}${failed}, so what they say is unknown; the others are shown. A record moved aside is listed under private_records_set_aside; look at any other in place.`,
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
  return [
    boundedAttentionLine(
      `Instruction capture could not read all of its sources, so what they hold is unknown, not none: ${codes.join(", ")}. Details: lervo application attention --json.`,
    ),
  ];
}

export function captureSourceDescription(
  item: InstructionCaptureSourceUnreadableAttentionItemV1,
): string {
  const count = item.unreadRecords === null ? "all" : String(item.unreadRecords);
  return [
    item.code,
    ...(item.path === null ? [] : [item.path]),
    `${count} unread`,
    ...(item.cause === null ? [] : [item.cause]),
  ].join(" · ");
}

/** An agent looks at the file; the next report reads it again. */
export function captureSourceStep(item: InstructionCaptureSourceUnreadableAttentionItemV1) {
  return {
    actor: "working agent",
    waitingSince: null,
    recommendation:
      item.path === null
        ? "Run lervo knowledge rules to see what is wrong with the store"
        : `Make ${item.path} readable`,
  };
}

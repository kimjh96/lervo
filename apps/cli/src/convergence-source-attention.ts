// Names each part of the knowledge convergence report that could not be read. The rest of the
// report still shows; what the part holds is unknown, never none.
import type { KnowledgeConvergenceContinuityAttentionItemV1 } from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import { ATTENTION_COMMAND, CONVERGENCE_DOCTOR_COMMAND } from "./attention-inspect-commands.js";
import { publicErrorCode } from "./command-error-output.js";
import { WORKING_AGENT_ACTOR } from "./working-agent-actor.js";

/** Each part with the finding that says it did not read, in the order the report lists them. */
const FINDING_CODES = {
  stage_holds: "convergence_stage_holds_unread",
  continuity: "convergence_continuity_unread",
} as const;

export type ConvergenceSource = keyof typeof FINDING_CODES;

/** The cause of a failed read that carries no code of its own. */
export const CONVERGENCE_SOURCE_READ_FAILED = "convergence_source_read_failed";

/** The command that reads a part again and says what is wrong with it. */
const INSPECT_COMMANDS: Record<ConvergenceSource, string> = {
  stage_holds: ATTENTION_COMMAND,
  continuity: CONVERGENCE_DOCTOR_COMMAND,
};

/** One part that did not read, with the code its read failed with. */
export interface UnreadConvergenceSource {
  readonly source: ConvergenceSource;
  readonly cause: string;
}

/** What `read` gives, or the part's name and cause when it fails. */
export async function readConvergenceSource<T>(
  source: ConvergenceSource,
  read: Promise<T>,
): Promise<{ value: T; unread: null } | { value: null; unread: UnreadConvergenceSource }> {
  try {
    return { value: await read, unread: null };
  } catch (error) {
    return {
      value: null,
      unread: { source, cause: publicErrorCode(error, CONVERGENCE_SOURCE_READ_FAILED) },
    };
  }
}

/** One item per part; nothing waits on the owner, and the next report reads each again. */
export function convergenceSourceAttentionItems(
  unread: readonly UnreadConvergenceSource[],
): KnowledgeConvergenceContinuityAttentionItemV1[] {
  return unread.map(({ source, cause }) => ({
    schemaVersion: 1,
    kind: "knowledge_convergence_continuity",
    itemId: `knowledge_convergence_continuity_${FINDING_CODES[source]}`,
    state: "observed",
    findingCode: FINDING_CODES[source],
    severity: "attention",
    detail: cause,
    // It is read now; when it stopped reading is recorded nowhere.
    observedAt: null,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction: messageText("attention.unreadConvergenceSource.instruction", { source, cause }),
  }));
}

/** The step for an item of this module, or null for any other continuity item. */
export function unreadConvergenceSourceStep(item: KnowledgeConvergenceContinuityAttentionItemV1): {
  actor: string;
  waitingSince: string | null;
  recommendation: string;
  inspectCommand: string;
} | null {
  const source = (Object.keys(FINDING_CODES) as ConvergenceSource[]).find(
    (candidate) => FINDING_CODES[candidate] === item.findingCode,
  );
  if (source === undefined) return null;
  const command = INSPECT_COMMANDS[source];
  return {
    actor: WORKING_AGENT_ACTOR,
    waitingSince: null,
    recommendation: messageText("attention.unreadConvergenceSource.next", { command }),
    inspectCommand: command,
  };
}

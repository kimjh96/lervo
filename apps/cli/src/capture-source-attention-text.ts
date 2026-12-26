// Every sentence the attention report shows for an owner-rule capture source that does not read.
import type { InstructionCaptureSourceCodeV1 } from "@lervo/application-contract";

/** What nobody can tell while the source does not read. */
const UNKNOWN_WHILE_UNREAD: Record<InstructionCaptureSourceCodeV1, string> = {
  instruction_candidates_unreadable: "which stored owner rules wait to be applied",
  instruction_capture_state_unreadable:
    "which decisions and rejected rules are held, and whether messages wait for a delegation",
  held_owner_rules_unreadable:
    "which submitted rules are held because the owner's words did not confirm them",
  instruction_capture_queue_unreadable: "which submitted rules wait in the queue",
  applied_owner_rules_unreadable: "which owner rules are in force",
  owner_rule_store_unreadable: "which owner rules the Lervo store holds in force",
  rule_apply_authority_unreadable: "whether this host may apply owner rules, so it applies none",
  instruction_apply_failures_unreadable: "which owner rules failed to apply, and why",
  owner_rule_folder_capacity_unreadable:
    "how many rules the full owner-rule folder holds and may hold",
  terminal_texts_unreadable: "how many texts given in a terminal were read for no rule",
  dropped_owner_words_unreadable:
    "how many of the owner's messages were given up before their agent got them",
  long_owner_turns_unreadable:
    "how many of the owner's messages were too long to keep or to read for rules",
  rule_sources_unreadable: "which owner rules no longer say what the sections they cite say",
};

const STORE_NAME = "the Lervo knowledge store";
const STORE_STEP = "Run lervo knowledge rules to see what is wrong with the store";

/** Where a source is and why it did not read; the store has no path of its own. */
export interface UnreadSourcePlace {
  readonly code: InstructionCaptureSourceCodeV1;
  readonly path: string | null;
  readonly cause: string | null;
}

const placeText = ({ path, cause }: UnreadSourcePlace) =>
  `${path ?? STORE_NAME}${cause === null ? "" : ` (${cause})`}`;

export const captureSourceStepText = (path: string | null) =>
  path === null ? STORE_STEP : `Make ${path} readable for your user`;

export const captureSourceUnreadText = (place: UnreadSourcePlace) =>
  `${place.code}: Lervo could not read ${placeText(place)}, so it is unknown ${UNKNOWN_WHILE_UNREAD[place.code]}. ${captureSourceStepText(place.path)}; the next report reads it again.`;

export const captureRecordsUnreadText = (place: UnreadSourcePlace, records: number) =>
  `${place.code}: Lervo could not read ${records} of the records in ${placeText(place)}, so what they say is unknown; the others are shown. A record moved aside is listed under private_records_set_aside; look at any other in place.`;

export const captureSourcesUnreadLine = (codes: readonly InstructionCaptureSourceCodeV1[]) =>
  `Instruction capture could not read all of its sources, so what they hold is unknown, not none: ${codes.join(", ")}. Details: lervo application attention --json.`;

export const unreadRecordsText = (records: number | null) =>
  records === null ? "all unread" : `${records} unread`;

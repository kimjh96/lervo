import {
  CURRENT_WORKSTREAM_PATH,
  KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND,
} from "@lervo/repository-knowledge";

/** What every problem below means for the turn; it stands between the code and its own sentence. */
export const WORKSTREAM_UNVERIFIED = "Lervo could not verify this checkout's workstream.";

const RESTORE_STEP = `Read ${CURRENT_WORKSTREAM_PATH}, keep what you need from it, and remove it; the next read restores the newest recorded workstream.`;

/**
 * Each reason a checkout's workstream cannot be verified, in words. A reason names a next step only
 * where one leads out of it: a lost or altered artifact has none.
 */
const WORKSTREAM_PROBLEMS = {
  workstream_projection_invalid: `The workstream file ${CURRENT_WORKSTREAM_PATH} could not be read.`,
  workstream_projection_unrecorded: `The current workstream differs from its latest committed event, and no event in its history recorded it. An update that is still being written looks the same for a moment, so read it once more first. ${RESTORE_STEP}`,
  workstream_projection_diverged: `The current workstream differs from its latest committed event: another update of the same revision was recorded after it, so the newest workstream does not continue this one. ${RESTORE_STEP}`,
  workstream_history_missing: `The current workstream has no committed snapshot event, and Lervo could not record ${CURRENT_WORKSTREAM_PATH} as its first one, because another write holds this checkout or was cut off in it. The file is unchanged, and the next read tries again. If this stays, run \`${KNOWLEDGE_MATERIALIZATION_RECOVERY_COMMAND}\`.`,
  workstream_history_not_recorded: `The current workstream has no committed snapshot event, and recording ${CURRENT_WORKSTREAM_PATH} as its first one failed. The file is unchanged, and the next read tries again.`,
  workstream_history_elsewhere:
    "The current workstream's events are in the registered repository's store, but this linked worktree records into its own: run Lervo with the registry the workspace was started with (LERVO_USER_STATE_DIRECTORY), or register the main checkout.",
  workstream_event_invalid:
    "The current workstream differs from its latest committed event: the event's own coordinates do not match the snapshot it names.",
  workstream_snapshot_missing: "The recorded workstream snapshot artifact is missing.",
  workstream_snapshot_invalid:
    "The recorded workstream snapshot artifact does not hold the bytes its event names.",
  workstream_origin_invalid: "The current workstream origin coordinates are invalid.",
  workstream_origin_missing: "The current workstream origin artifact is missing or invalid.",
} as const;

/** The lifecycle issue of a workstream that could not be read for a reason no problem above names. */
export const WORKSTREAM_STATE_INVALID = "workstream_state_invalid";

export type WorkstreamProblemCode = keyof typeof WORKSTREAM_PROBLEMS;

/** The checkout's workstream could not be verified; the code says which check failed. */
export class WorkstreamProblem extends Error {
  constructor(
    readonly code: WorkstreamProblemCode,
    options?: ErrorOptions,
  ) {
    super(WORKSTREAM_PROBLEMS[code], options);
    this.name = "WorkstreamProblem";
  }
}

export function isWorkstreamProblemCode(code: string): code is WorkstreamProblemCode {
  return Object.hasOwn(WORKSTREAM_PROBLEMS, code);
}

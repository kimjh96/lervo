import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { appendKnowledgeStoreEvent } from "./knowledge-store-events.js";
import {
  ACTION_CHECK_CAUSE_EVENT_SCHEMA_VERSION,
  actionCheckCauseWritable,
  requireWritable,
} from "./knowledge-store-writability.js";

/** Why a check let its action run unchecked (ADR-0855). */
export type KnowledgeActionCheckFailureCause =
  /** The check did not answer before its hook stopped waiting. */
  | "deadline"
  /** The Git hook found no `lervo` to run. */
  | "lervo_missing"
  /** The gate process failed or could not start. */
  | "gate_failed"
  /** The check itself threw. */
  | "check_failed"
  /** The launch records that name the session's agent did not read. */
  | "session_unreadable";

/** What a `failed_open` check knows of why it failed, as schema 29 records it (ADR-0855). */
export type KnowledgeActionCheckFailure = {
  /** One check's ID, so a reader counts one action per check ID; absent when none was minted. */
  checkId?: string;
} & (
  | {
      cause: "deadline";
      /** What the check decided once it finished after its deadline; absent until it does. */
      lateOutcome?: "allowed" | "held";
    }
  | { cause: Exclude<KnowledgeActionCheckFailureCause, "deadline">; lateOutcome?: never }
);

/** One check of a consequential action, as `knowledge.action.checked` records it (events). */
export type KnowledgeActionCheck = {
  actor: "agent" | "unmanaged";
  /** `sha256(<provider session id>)`; required for an agent, absent for an unmanaged actor. */
  sessionDigest?: string;
  checkoutDigest: string;
  action: "commit" | "push" | "merge" | "claim";
  enforcementPoint: "provider_hook" | "git_hook" | "lervo_cli";
  acknowledgedRuleSetDigest: string | null;
  currentRuleSetDigest: string | null;
  versionVerification: "verified" | "unverified";
} & (
  | {
      outcome: "allowed" | "held";
      /**
       * The ID its hook minted for the check, so a reader tells one action's checks from another's;
       * absent where none was minted. A `failed_open` check names it in its failure.
       */
      checkId?: string;
      failure?: never;
    }
  | { outcome: "failed_open"; checkId?: never; failure?: KnowledgeActionCheckFailure }
);

/**
 * Records a checked action in the knowledge store. Each check is its own event, its time part of
 * its identity: two commits in one second at one checkout are both recorded, a retried record of
 * the same check is not. Only digests and enumerated values are recorded, never a path or command.
 * A failure and a check ID are written at schema 29 where the writer selects it; below it the
 * check is written without them, and a reader reads its cause as unknown and its check as its own.
 */
export function recordKnowledgeActionCheck(
  storage: KnowledgeStoreStorage,
  check: KnowledgeActionCheck,
  now: Date,
  /** Tells two checks of the same action at the same instant apart, such as replayed marker lines. */
  distinct: number | string = 0,
): string {
  requireWritable(storage);
  const { failure, checkId, ...checked } = check;
  const writable = actionCheckCauseWritable(storage);
  const caused = failure !== undefined && writable;
  const id = writable ? (failure?.checkId ?? checkId) : undefined;
  const payload = {
    ...checked,
    ...(caused
      ? {
          failedOpenCause: failure.cause,
          ...(failure.lateOutcome === undefined ? {} : { lateOutcome: failure.lateOutcome }),
        }
      : {}),
    ...(id === undefined ? {} : { checkId: id }),
    occurredAt: now.toISOString(),
  };
  return appendKnowledgeStoreEvent(
    storage,
    "knowledge.action.checked",
    payload,
    [payload, distinct],
    caused || id !== undefined ? ACTION_CHECK_CAUSE_EVENT_SCHEMA_VERSION : undefined,
  );
}

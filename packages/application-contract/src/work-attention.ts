// The owner's list of work records (ADR-0700).
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * Work that waits for the owner, or that its agent does not start. One item per open record. The
 * only words an item carries are those of its open question, given to be read with the record. `requiresUserAction` is false only for `waiting`.
 */
export interface WorkForOwnerAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "work_for_owner";
  state: "action_required" | "lervo_debt";
  /** The work record. */
  workItemId: string;
  title: string;
  /**
   * `question`: it asks the owner. `stopped`: the owner stopped it. `result`: its result is with the
   * owner. `stuck`: nobody below moved it. `not_started`: its turn did not start, see `code`.
   * `limited`: a usage limit that named no reset time. `waiting`: nobody has started it for ten
   * minutes although its agent is free.
   */
  reason:
    | "question"
    | "stopped"
    | "result"
    | "stuck"
    | "not_started"
    | "limited"
    | "waiting"
    /**
     * Its `approval` or `landing` wait has not changed for a day (ADR-0737), named by `code`: its
     * holder must open a review, or the default branch has not held its approved commit.
     */
    | "waiting_too_long"
    /** Its conversation is closed, so no agent takes it up there. */
    | "conversation_closed";
  /**
   * Why the turn did not start, for `not_started`; `unknown` when it may have been written. The
   * wait, `approval` or `landing`, for `waiting_too_long`.
   */
  code: string | null;
  /**
   * What the record asks, for `question`, when its title does not say it: the words its asker gave,
   * or `words: null` when this host kept none. Null for every other item.
   */
  question: { words: string | null } | null;
  /** The agent that does the work, and its conversation. */
  agentId: string;
  workspaceId: string;
  /** When the record last changed. */
  since: string;
}

/**
 * A registered repository of this host whose work records Lervo cannot use: no agent is called for
 * work there. One item per repository, in every project's report.
 */
export interface WorkRecordsUnavailableAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "work_records_unavailable";
  /** `lervo_debt` for `inactive`: Lervo upgrades it itself. */
  state: "action_required" | "lervo_debt";
  /** The repository: an absolute path on this host. */
  path: string;
  /** `inactive`: its event history is not upgraded. `unreadable`: it does not open or read. */
  reason: "inactive" | "unreadable";
  code: string;
}

/**
 * Old commitments, owed answers, or held messages that have not become work records (ADR-0700). They
 * stay where they are and nobody acts on them; each start of the core tries again. One item per
 * reason and repository.
 */
export interface WorkRecordsUnmovedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "work_records_unmoved";
  state: "lervo_debt";
  code: string;
  /** How many wait, when that is known. */
  waiting: number | null;
  since: string;
}

/**
 * Turns the core holds back for this computer's memory (pli_e350d104). One
 * item for a project while any of its turns waits. The core starts them itself, one after another,
 * once the level is no longer critical.
 */
export interface TurnsWaitForMemoryAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "turns_wait_for_memory";
  state: "lervo_debt";
  /**
   * The strongest reason among these turns: the level was critical, it could not be read, or turns
   * of another project that waited for one of these go first. Null when what waits does not read.
   */
  reason: "critical" | "level_unread" | "behind_others" | null;
  /** The kernel's level when it was last read; `unknown` when it, or what waits, does not read. */
  level: "normal" | "warning" | "critical" | "unknown";
  /** Since when the longest of them waits, and when the level was last read; null when unknown. */
  since: string | null;
  readAt: string | null;
  /** The turns that wait, or null when what waits could not be read. */
  turns:
    | readonly {
        /** The work record the turn is for, at the revision that calls, and its title when known. */
        workItemId: string;
        revision: number;
        title: string | null;
        agentId: string;
        workspaceId: string;
      }[]
    | null;
}

/**
 * A registered repository whose work ledger fold could not be kept beside its store (pli_c7df2503):
 * every process there reads its work events from the first again, which takes longer the more
 * there are. One item per repository, in every project's report, until a fold is kept.
 */
export interface WorkLedgerFoldUnkeptAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "work_ledger_fold_unkept";
  /**
   * `action_required` for `unwritable`: the owner's file system refused it. `lervo_debt` otherwise:
   * Lervo's own fold is too large, holds what the file cannot keep, or another process held it.
   */
  state: "action_required" | "lervo_debt";
  /** The repository: an absolute path on this host. */
  path: string;
  /** Why, or `unknown` when the note of it does not read. */
  reason: "over_bound" | "unencodable" | "no_code_identity" | "unwritable" | "busy" | "unknown";
  /** The fold's size in bytes, for `over_bound`. */
  bytes: number | null;
  /** The file system's code, for `unwritable`. */
  code: string | null;
  /** The work event the refused fold had read to; null when unknown. */
  seq: number | null;
}

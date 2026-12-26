import { createHash } from "node:crypto";

import type {
  TurnLeftUncheckedAttentionItemV1,
  UncheckedTurnsUnreadableAttentionItemV1,
} from "@lervo/application-contract";

import { UNCHECKED_TURNS, type UncheckedTurnsReading } from "./unchecked-turn-record.js";

type Item = TurnLeftUncheckedAttentionItemV1 | UncheckedTurnsUnreadableAttentionItemV1;

/** How much of the session ID's digest names an item: enough to tell 64 sessions apart. */
const DIGEST_HEX_LENGTH = 16;

/** An agent looks at it when it can; nothing waits on the owner. */
const BASE = {
  schemaVersion: 1,
  state: "observed",
  actionOwner: "agent",
  requiresUserAction: false,
  blocking: false,
} as const;

/**
 * One item per session whose last turn ended unchecked with no later check kept (ADR-0981), or one
 * that says the record of such turns does not read. The session is named by a digest.
 */
export function uncheckedTurnAttentionItems(
  reading: UncheckedTurnsReading | null | undefined,
): Item[] {
  if (reading === null || reading === undefined) return [];
  if (reading.status === "unreadable")
    return [
      {
        ...BASE,
        kind: "unchecked_turns_unreadable",
        itemId: "unchecked_turns_unreadable",
        path: UNCHECKED_TURNS,
        instruction:
          `The record of turns that ended unchecked, ${UNCHECKED_TURNS}, does not read, so whether ` +
          `there are any is unknown, and no such turn can be kept until it is gone. Look at ` +
          `uncommitted changes in the repository's worktrees with \`git status\`, then remove it.`,
      },
    ];
  return reading.turns.map((turn) => ({
    ...BASE,
    kind: "turn_left_unchecked",
    itemId: `turn_left_unchecked:${createHash("sha256").update(turn.sessionId).digest("hex").slice(0, DIGEST_HEX_LENGTH)}`,
    path: turn.path,
    code: turn.code,
    unrecorded: turn.unrecorded,
    since: turn.recordedAt,
    instruction:
      `Lervo could not check a turn's changes in ${turn.path} against other conversations' work ` +
      `(${turn.code}), and could not keep that check for later (${turn.unrecorded}), so nothing ` +
      `checks them until that session ends another turn. Look at them with \`git status\` there; ` +
      `if both codes come back, fix their cause first.`,
  }));
}

/** The session's next checked turn drops the item; until then an agent looks at the changes. */
export function uncheckedTurnStep(item: Item) {
  return item.kind === "turn_left_unchecked"
    ? {
        actor: "working agent",
        waitingSince: item.since,
        recommendation: `Look at the uncommitted changes in ${item.path} with git status`,
      }
    : {
        actor: "working agent",
        waitingSince: null,
        recommendation: `Look at the worktrees' uncommitted changes, then remove ${item.path}`,
      };
}

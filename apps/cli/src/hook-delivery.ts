// What a provider hook's bounded delivery came to: told, nothing to tell, or not finished and why
// (rule_71ba2fb3, rule_6fe42568). A delivery that ran out of time, found its record locked, or could
// not read it once answered `null`, the same as nothing to tell, so nobody saw that a rule's break
// was not told. Every delivery of a hook goes through here, so each ends as one of the three.
import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import {
  TerminalHookFailure,
  terminalHookFailureReason,
  withinTerminalDeadline,
} from "./terminal-hook-budget.js";

/** What a hook was to tell, or to look at. */
export const HOOK_DELIVERIES = [
  /** Breaks in the session's words (ADR-0854). */
  "send_back",
  /** Breaks in committed text (ADR-0968). */
  "written_send_back",
  /** The look at a turn's end whether told breaks were corrected (ADR-0968). */
  "written_settle",
  /** A change of the agent's work, or a call for it (ADR-0700). */
  "work_change",
  /** The request to record a text's duties, in a trial (ADR-0974). */
  "duty_check",
  /** Whether the checkout runs its repository's own hooks, for a push without them (ADR-0704). */
  "repository_hooks",
] as const;
export type HookDeliveryName = (typeof HOOK_DELIVERIES)[number];

/**
 * Why a delivery did not finish: its time ran out, another writer held its record, or a read or a
 * write failed. `not_taken_back`: the answer went out without it, and it could not be marked untold
 * again, so no later call tells it. `not_marked`: how far the answer told could not be kept, so the
 * next call reads the same again, and may tell it twice.
 */
export const UNFINISHED_CAUSES = [
  "deadline",
  "lock",
  "failed",
  "not_taken_back",
  "not_marked",
] as const;
export type UnfinishedCause = (typeof UNFINISHED_CAUSES)[number];

export interface UnfinishedDelivery {
  readonly delivery: HookDeliveryName;
  readonly cause: UnfinishedCause;
  /** The failure's name and code, never its message, which can name a path; null for a limit. */
  readonly kind: string | null;
  /** The session was told so by an earlier call, so the answer does not say it again. */
  readonly repeated?: true;
}

export type HookDelivery<Told> =
  | { readonly status: "told"; readonly told: Told }
  | { readonly status: "nothing" }
  | { readonly status: "unfinished"; readonly unfinished: UnfinishedDelivery };

export const NOTHING_TO_TELL = { status: "nothing" } as const;

/** The failure of a delivery whose hook no longer waits for it. */
export const hookWentOn = () => new TerminalHookFailure("hook_deadline_exceeded");

export function unfinishedDelivery(delivery: HookDeliveryName, error: unknown): UnfinishedDelivery {
  if (terminalHookFailureReason(error) === "hook_deadline_exceeded")
    return { delivery, cause: "deadline", kind: null };
  if (isSqliteLockContention(error)) return { delivery, cause: "lock", kind: null };
  return { delivery, cause: "failed", kind: failedOpenReplayKind(error) };
}

/**
 * Runs `deliver` for at most `limitMs`. It answers what it tells, or null for nothing, and throws
 * for whatever kept it from knowing; `abandoned` aborts as the hook goes on without it. Work past
 * the limit is reported abandoned as `work`. Never throws.
 */
export async function deliverWithin<Told>(
  {
    delivery,
    work,
    limitMs,
  }: { delivery: HookDeliveryName; work: TerminalWorkName; limitMs: number },
  deliver: (abandoned: AbortSignal) => Promise<Told | null>,
): Promise<HookDelivery<Told>> {
  try {
    const told = await withinTerminalDeadline(performance.now() + limitMs, work, deliver);
    return told === null ? NOTHING_TO_TELL : { status: "told", told };
  } catch (error) {
    return { status: "unfinished", unfinished: unfinishedDelivery(delivery, error) };
  }
}

/** Keeps what an answer that is out told; a mark that cannot be kept is added to `missed`. */
export async function markTold(
  delivery: HookDeliveryName,
  mark: () => Promise<void>,
  missed: UnfinishedDelivery[],
): Promise<void> {
  try {
    await mark();
  } catch (error) {
    const { kind, cause } = unfinishedDelivery(delivery, error);
    missed.push({ delivery, cause: "not_marked", kind: kind ?? cause });
  }
}

/** What a delivery tells, or null; one that did not finish is added to `missed`. */
export function toldOf<Told>(
  delivery: HookDelivery<Told>,
  missed: UnfinishedDelivery[],
): Told | null {
  if (delivery.status === "unfinished") missed.push(delivery.unfinished);
  return delivery.status === "told" ? delivery.told : null;
}

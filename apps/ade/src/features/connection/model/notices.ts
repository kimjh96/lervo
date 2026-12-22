import type { AttentionReadResult } from "@lervo/session-host-contract";

import type { ConnectionState } from "../../../ports";
import type { AppUpdate, HostUpdate } from "./store";

/** The code a session host that could not be started or reached is shown with. */
export const START_FAILED_CODE = "session_host_unavailable";
/** The code a resident core that could not be reached is shown with when no reason is known. */
export const CORE_FAILED_CODE = "core_unavailable";

/**
 * One notice the sidebar footer can show, most urgent kind first (owner-confirmed mockup,
 * 2026-11-30). The waits and `restarted` pass by themselves and count in nothing. Every other kind
 * stays until something is done about it, has a detail, and counts in "+N": a failure, an offer,
 * missing knowledge the owner has to bring here, or a problem only a person can solve.
 */
export type Notice =
  /** `of` is what could not start: Try again retries that one. `code` tells why. */
  | { readonly kind: "startFailed"; readonly of: "sessionHost" | "core"; readonly code: string }
  /** No producer yet: the ADE has no Hub connection state. The slot keeps its place and copy. */
  | { readonly kind: "hubUnreachable"; readonly since: number }
  | { readonly kind: "restartFailed"; readonly code: string }
  /**
   * One line for every pending update. `stops` is how many turns Restart stops now when the
   * session host restarts too, and null when only the application does.
   */
  | { readonly kind: "updated"; readonly stops: number | null }
  /** The current project keeps its Lervo knowledge in the store, and this host has none of it. */
  | { readonly kind: "knowledgeEmpty" }
  /** One problem only a person can solve; `item.code` says which. */
  | { readonly kind: "attention"; readonly item: AttentionReadResult["items"][number] }
  /** Whether something needs a person is not known; `codes` name what could not be checked. */
  | { readonly kind: "attentionUnread"; readonly codes: readonly string[] }
  | { readonly kind: "restarting" }
  | { readonly kind: "reconnecting" }
  | { readonly kind: "connecting" }
  | { readonly kind: "restarted" };

export type NoticeKind = Notice["kind"];

/** Tells one listed notice from another: only problems share a kind, so each adds its own ID. */
export function noticeKey(notice: Notice): string {
  return notice.kind === "attention" ? `attention:${notice.item.id}` : notice.kind;
}

/** The kinds that wait for something to finish; they show only after the wait's delay. */
const WAITS: ReadonlySet<NoticeKind> = new Set(["restarting", "reconnecting", "connecting"]);

/** Whether `notice` stays until something is done about it, so it has a detail and counts in "+N". */
export function counts(notice: Notice): boolean {
  return !WAITS.has(notice.kind) && notice.kind !== "restarted";
}

/** Whether `notice` waits for something to finish. */
export function waits(notice: Notice): boolean {
  return WAITS.has(notice.kind);
}

/** What a notice's action does: start the core again, reconnect the session host, or restart. */
export type NoticeAction = "retryCore" | "reconnect" | "restart";

/**
 * The action `notice`'s button takes. Try again retries what could not start, read from `of` and
 * never from the code, which names why and differs by cause; every other action restarts for
 * updates.
 */
export function noticeAction(notice: Notice): NoticeAction {
  if (notice.kind !== "startFailed") return "restart";
  return notice.of === "core" ? "retryCore" : "reconnect";
}

/** What the footer's notices are read from. */
export interface NoticeSources {
  readonly state: ConnectionState;
  readonly update: HostUpdate;
  readonly appUpdate: AppUpdate;
  /** The core reports the current project's knowledge missing on this host (ADR-0687). */
  readonly knowledgeEmpty: boolean;
  /** Why the session host could not reach its core when it tried, or null while it could. */
  readonly coreFailure: string | null;
  /** What only a person can solve for the current project; null while nothing says. */
  readonly attention: AttentionReadResult | null;
  /** How many turns run now in every conversation: a session host restart stops them. */
  readonly turns: number;
}

/**
 * Every notice the sources hold, most urgent first. An application restart closes the window
 * before a wait could show, so it has none; a session host restart's wait stands for the
 * connection's, so only one wait is listed.
 */
export function footerNotices(sources: NoticeSources): readonly Notice[] {
  const { state, update, appUpdate, knowledgeEmpty, coreFailure, attention, turns } = sources;
  const notices: Notice[] = [];
  if (state === "unavailable")
    notices.push({ kind: "startFailed", of: "sessionHost", code: START_FAILED_CODE });
  else if (coreFailure !== null)
    notices.push({ kind: "startFailed", of: "core", code: coreFailure });
  if (appUpdate.kind === "failed") notices.push({ kind: "restartFailed", code: appUpdate.code });
  else if (update.kind === "failed") notices.push({ kind: "restartFailed", code: update.code });
  // While the window relaunches, its Restart has been pressed, so nothing offers it again.
  const relaunching = appUpdate.kind === "restarting";
  const appPending = appUpdate.kind === "available";
  // A failed session host restart is still pending: Restart tries it again with the application.
  const hostPending = update.kind === "available" || update.kind === "failed";
  if (!relaunching && (appPending || update.kind === "available"))
    notices.push({ kind: "updated", stops: hostPending ? turns : null });
  if (knowledgeEmpty) notices.push({ kind: "knowledgeEmpty" });
  for (const item of attention?.items ?? []) notices.push({ kind: "attention", item });
  if (attention !== null && attention.unread.length > 0)
    notices.push({ kind: "attentionUnread", codes: attention.unread });
  if (update.kind === "restarting") notices.push({ kind: "restarting" });
  else if (state === "reconnecting" || state === "connecting") notices.push({ kind: state });
  if (update.kind === "restarted") notices.push({ kind: "restarted" });
  return notices;
}

/** The one line the footer shows: the most urgent notice, and how many others count. */
export interface FooterLine {
  readonly top: Notice;
  /** The notices that count, the top one first when it counts; the open footer lists them. */
  readonly counted: readonly Notice[];
  /** The "+N": how many counted notices the top one stands for besides itself. */
  readonly more: number;
}

/**
 * The line for `notices`, or null when none shows. A wait shows only when nothing counts, and
 * `restarted` only when nothing else is listed.
 */
export function footerLine(notices: readonly Notice[]): FooterLine | null {
  const counted = notices.filter(counts);
  const top = counted[0] ?? notices.find(waits) ?? notices[0];
  if (top === undefined) return null;
  return { top, counted, more: Math.max(0, counted.length - 1) };
}

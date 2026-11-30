// The refusal's message (Lervo ADE coordination, "The message"): one paragraph that says what
// stopped, the path, the holder, why, what to do next and when to try again, and where the holder
// works. It names no time: a live lease renews while its holder works, so its expiry is not when
// the path frees. The guidance comes before the holder's conversation title, so a long message
// never loses it.
import { MAX_CLAIM_REASON_CHARACTERS } from "@lervo/adapter-contract";

import type { ClaimHolder } from "./claim-contract.js";

const LISTED_PATHS = 3;
/** The most characters of one path the message shows; a longer path keeps its start and end. */
const MAXIMUM_SHOWN_PATH_CHARACTERS = 200;
export const CONFLICT_REASON =
  "Two agents changing one path in parallel conflict when their work integrates.";

function shownPath(path: string): string {
  if (path.length <= MAXIMUM_SHOWN_PATH_CHARACTERS) return path;
  const half = (MAXIMUM_SHOWN_PATH_CHARACTERS - 1) / 2;
  return `${path.slice(0, Math.floor(half))}…${path.slice(-Math.ceil(half))}`;
}

/** Up to three paths in backquotes, and how many more. */
export function listedPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, LISTED_PATHS).map((path) => `\`${shownPath(path)}\``);
  const more = paths.length - shown.length;
  if (more > 0) return `${shown.join(", ")}, and ${more} more ${more === 1 ? "path" : "paths"}`;
  if (shown.length < 3) return shown.join(" and ");
  return `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}`;
}

/** Whether `inner` lies strictly below the scope `outer`; `.` and `*` cover every path. */
function within(inner: string, outer: string): boolean {
  return outer === "." || outer === "*" || inner.startsWith(`${outer}/`);
}

/**
 * The paths a refusal names: the holder's own when they differ from the requested ones, with the
 * requested ones after them, so the agent knows which file is taken, such as
 * "`docs/a.md` (inside `docs`)".
 */
function refusedSubject(
  paths: readonly string[],
  heldPaths: readonly string[] | undefined,
): { readonly subject: string; readonly plural: boolean } {
  if (heldPaths === undefined || heldPaths.length === 0)
    return { subject: listedPaths(paths), plural: paths.length > 1 };
  const relates = (relation: (held: string, requested: string) => boolean) =>
    heldPaths.every((held) => paths.some((path) => held === path || relation(held, path)));
  const relation = relates(within)
    ? "inside"
    : relates((held, path) => within(path, held))
      ? "which contains"
      : "overlapping";
  return {
    subject: `${listedPaths(heldPaths)} (${relation} ${listedPaths(paths)})`,
    plural: heldPaths.length > 1,
  };
}

/** The holder's name with its role. */
export function holderLabel(holder: ClaimHolder): string {
  return holder.roleName === "" ? holder.displayName : `${holder.displayName} (${holder.roleName})`;
}

/** Where the holder works, after the guidance, or nothing when its conversation is unknown. */
function where(holder: ClaimHolder): string {
  return holder.conversationTitle === null
    ? ""
    : ` ${holder.displayName} works in the conversation "${holder.conversationTitle}".`;
}

/**
 * The choices a holder leaves: mentioning it when it is a team agent, other paths, or waiting for
 * `waitFor`. A holder of unknown origin is never mentioned.
 */
function choices(holder: ClaimHolder, waitFor: string): string {
  return holder.origin === "team"
    ? `Mention @${holder.displayName} with the change you need, continue with other paths, or ${waitFor}.`
    : `Continue with other paths, or ${waitFor}.`;
}

/**
 * When a lease's path frees: a conversation's lease gives up what its turn did not change when
 * that turn ends, and another lease once its holder's change is sealed.
 */
function leaseWait(holder: ClaimHolder): string {
  const team = holder.origin === "team";
  if (holder.workspaceId === null)
    return `try again after ${team ? `${holder.displayName}'s` : "that"} change is sealed`;
  return `try again after ${team ? `${holder.displayName}'s` : "that conversation's"} current turn ends`;
}

/**
 * Whose uncommitted change holds the path, and what Lervo saw in that worktree just before it
 * judged, so the writer can check it: "Lervo sees `src/a.ts` modified in `/w/arin`". When Lervo
 * could not look in time, the sentence says so and names the worktree to check.
 */
export function changedSentence(
  subject: string,
  plural: boolean,
  holder: ClaimHolder,
  who: string = holderLabel(holder),
): string {
  const be = plural ? "have" : "has";
  const seen = holder.seen ?? null;
  const worktree = holder.worktree ?? null;
  if (seen !== null && worktree !== null)
    return `${subject} ${be} an uncommitted change by ${who}: Lervo sees \`${shownPath(seen.file)}\` ${seen.change} in ${holder.displayName}'s worktree \`${shownPath(worktree)}\`.`;
  const turn = holder.origin === "team" ? `${holder.displayName}'s` : "that conversation's";
  const recorded = `${subject} ${plural ? "were" : "was"} changed by ${who}, and that change was not committed as of ${turn} last turn end.`;
  return worktree === null
    ? recorded
    : `${recorded} Lervo could not look at ${holder.displayName}'s worktree \`${shownPath(worktree)}\` just now.`;
}

function heldMessage(
  code: string,
  subject: string,
  plural: boolean,
  holder: ClaimHolder,
): string | null {
  const these = plural ? "these paths" : "this path";
  const guidance = `${CONFLICT_REASON} Do not write ${these} another way.`;
  if (holder.origin === "lervo")
    return `${subject} ${plural ? "are" : "is"} claimed by Lervo's knowledge maintenance. ${guidance} Continue with other paths, or try again once that maintenance finishes.`;
  // Only an uncommitted change holds, and the holder's turn end records what it committed, so a
  // commit frees the path once that turn ends (ADR-0679).
  const team = holder.origin === "team";
  const turn = team ? `${holder.displayName}'s` : "that conversation's";
  const committed = team
    ? `try again after ${holder.displayName} commits that change and ${turn} current turn ends`
    : `try again after that change is committed and ${turn} current turn ends`;
  if (code === "path_leased")
    return `${subject} ${plural ? "are" : "is"} claimed by ${holderLabel(holder)}. ${guidance} ${choices(holder, leaseWait(holder))}${where(holder)}`;
  if (code === "path_changed_unsealed")
    return `${changedSentence(subject, plural, holder)} ${guidance} ${choices(holder, committed)}${where(holder)}`;
  if (code === "path_awaiting_integration")
    return `${subject} ${plural ? "are" : "is"} part of a sealed change by ${holderLabel(holder)} that has not integrated yet. ${guidance} ${choices(holder, "try again once that change integrates")}${where(holder)}`;
  return null;
}

function unheldMessage(code: string, subject: string, plural: boolean): string {
  const be = plural ? "are" : "is";
  const these = plural ? "these paths" : "this path";
  if (code === "outside_responsibility")
    return `${subject} ${be} outside your responsibility paths. Do not write ${these} another way. Mention an agent whose responsibility covers ${plural ? "them" : "it"} with the change you need, or continue with other paths.`;
  if (code === "path_outside_workspace")
    return `${subject} ${be} in another checkout of this repository, outside this conversation's worktree. A write there would bypass the conversation's claims and could overwrite someone else's work. Write inside the conversation's own worktree instead.`;
  if (code === "lease_path_limit")
    return `This conversation's claims are at their limit, and ${subject} cannot join them without overlapping another holder. Seal the committed part of the change first with \`lervo workspace seal --write\`, then continue.`;
  return `${subject} ${be} held by another agent. Do not write ${these} another way. Continue with other paths.`;
}

/**
 * The message the agent receives for a refusal, at most the adapter's 2,048 characters. Lervo's
 * own agents are never mentioned, so their refusals offer only other paths or waiting.
 */
export function claimRefusalMessage(input: {
  readonly code: string;
  readonly paths: readonly string[];
  /** The holder's paths that overlap `paths`, when they differ from them. */
  readonly heldPaths?: readonly string[];
  readonly holder: ClaimHolder | null;
}): string {
  const { subject, plural } = refusedSubject(input.paths, input.heldPaths);
  const holder = input.holder;
  const body =
    (holder === null ? null : heldMessage(input.code, subject, plural, holder)) ??
    unheldMessage(input.code, subject, plural);
  const message = `Lervo stopped this write. ${body}`;
  return message.length <= MAX_CLAIM_REASON_CHARACTERS
    ? message
    : `${message.slice(0, MAX_CLAIM_REASON_CHARACTERS - 1)}…`;
}

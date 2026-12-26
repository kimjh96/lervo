// Owner rules an agent submitted that the owner's words did not confirm. Nothing is in force, and
// nothing is dropped without a word: each stays visible in attention and in
// `lervo knowledge instruction capture` until it is stored, dismissed, or closed by a review
// (ADR-0710). One private file each, so a capture cycle that rewrites its own state never loses one.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, stableId } from "@lervo/repository-knowledge";

import {
  holdsSomething,
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
  readPrivateGoingOn,
  writePrivate,
} from "./instruction-capture-private-file.js";
import {
  listQueuedInstructionCaptures,
  removeQueuedInstructionCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { waitForRoomToHold } from "./instruction-capture-assessable.js";
import {
  boundedStatement,
  heldText,
  type ProposedOwnerRule,
} from "./instruction-capture-held-rule-text.js";
import {
  heldSince,
  readInstructionCaptureState,
  type HeldCapture,
} from "./instruction-capture-state.js";
import {
  dismissHeldCapture as dismissStateHeldCapture,
  reopenClosedStateCapture,
} from "./instruction-capture-state-edits.js";

export { proposedOwnerRule, type ProposedOwnerRule } from "./instruction-capture-held-rule-text.js";

export const HELD_RULES_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/held-rules`;
const NAME = /^kcap_[a-f0-9]{24}\.json$/u;
const MAXIMUM_HELD_RULES = 64;
const MAXIMUM_HELD_REASONS = 16;
/** Records of closed rules kept; past it the oldest close goes first, as the state's list does. */
const MAXIMUM_CLOSED_RULES = 64;
const DAY_MILLISECONDS = 24 * 3_600_000;
const HELD_DAYS = 30;
/** How long the list says a rule is about to go before it goes. */
const LEAVING_DAYS = 7;

function heldRule(value: unknown): HeldCapture | null {
  const item = value as Partial<HeldCapture> | null;
  return item !== null &&
    typeof item === "object" &&
    item.kind === "owner_words_unmatched" &&
    typeof item.captureId === "string" &&
    typeof item.title === "string" &&
    typeof item.statement === "string" &&
    typeof item.capturedAt === "string"
    ? (item as HeldCapture)
    : null;
}

/**
 * Every held-rule file, closed ones included, and the names of those this version does not know.
 * One that does not read is moved aside whole, so it never hides the others.
 */
async function readHeldRuleFiles(
  root: string,
): Promise<{ rules: HeldCapture[]; unread: string[] }> {
  let names: string[];
  try {
    names = (await readdir(resolve(root, HELD_RULES_ROOT))).filter((name) => NAME.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { rules: [], unread: [] };
    throw error;
  }
  const rules: HeldCapture[] = [];
  const unread: string[] = [];
  for (const name of names) {
    const value = await readPrivateGoingOn(
      root,
      HELD_RULES_ROOT,
      name,
      MAXIMUM_PRIVATE_RECORD_BYTES,
      holdsSomething,
    );
    if (value === null) continue;
    const rule = heldRule(value);
    if (rule !== null && `${rule.captureId}.json` === name) rules.push(rule);
    else unread.push(name);
  }
  return { rules, unread };
}

const heldRuleFiles = async (root: string) => (await readHeldRuleFiles(root)).rules;

/** The rules still held: Lervo debt. A closed one is only the record of why it is not. */
export async function readHeldRules(
  root: string,
): Promise<{ rules: HeldCapture[]; unread: string[] }> {
  const { rules, unread } = await readHeldRuleFiles(root);
  return { rules: rules.filter((rule) => rule.closed === undefined), unread };
}

const heldRules = async (root: string) => (await readHeldRules(root)).rules;

/**
 * Holds one unconfirmed rule; the same text again is the same item. `null` when 64 are held, so the
 * caller says it was not kept instead of one being dropped for it. A rule a review closed stays
 * closed: submitting the same text again is not held again (ADR-0710).
 */
export async function holdOwnerRule(
  root: string,
  input: {
    proposed: ProposedOwnerRule;
    reasonIds: readonly string[];
    now: Date;
    /** ADR-0809: the rule in force this held restatement would replace. */
    restates?: string;
  },
): Promise<string | null> {
  const { title, statement, captureId } = heldText(input.proposed);
  const files = await heldRuleFiles(root);
  if (files.some((entry) => entry.captureId === captureId && entry.closed !== undefined))
    return captureId;
  const held = files.filter((entry) => entry.closed === undefined);
  if (held.length >= MAXIMUM_HELD_RULES && !held.some((entry) => entry.captureId === captureId))
    return null;
  const entry: HeldCapture = {
    captureId,
    kind: "owner_words_unmatched",
    source: "terminal_prompt",
    title: title === "" ? "Owner rule" : title,
    statement,
    subjectKey: null,
    summaryHash: sha256(`${title}\0${statement}`),
    // Submitted again, it is wanted still: its time starts over.
    capturedAt: input.now.toISOString(),
    // The classification's reasons and the check's own (up to 8, `cross_check.`) both fit.
    reasonIds: [...new Set(input.reasonIds)].sort().slice(0, MAXIMUM_HELD_REASONS),
    ...(input.restates === undefined ? {} : { restates: input.restates }),
  };
  await writePrivate(root, HELD_RULES_ROOT, `${captureId}.json`, entry);
  return captureId;
}

/**
 * Holds a submitted rule that settled without being stored and takes it off the queue; without room
 * it waits there, shown as held, until there is.
 */
export async function holdSettledRule(
  root: string,
  capture: QueuedInstructionCapture,
  reasonId: string,
  now: Date,
): Promise<void> {
  if (capture.proposedRule !== undefined) {
    const held = await holdOwnerRule(root, {
      proposed: capture.proposedRule,
      reasonIds: [reasonId],
      now,
      ...(capture.restates === undefined ? {} : { restates: capture.restates }),
    });
    if (held === null) return waitForRoomToHold(root, capture, reasonId);
  }
  await removeQueuedInstructionCapture(root, capture.captureId);
}

/** Holds the rules that wait, oldest first, as far as there is room. */
async function holdWaitingRules(root: string, now: Date): Promise<void> {
  for (const capture of await listQueuedInstructionCaptures(root))
    if (capture.waitsForRoom !== undefined)
      await holdSettledRule(root, capture, capture.waitsForRoom, now);
}

/**
 * Removes rules held for 30 days, and never one the list has not shown as leaving for seven days: a
 * host that ran nothing for a month marks a rule first and removes it a week later. The record of a
 * close is kept 30 days from closing, and only the newest 64.
 */
export async function pruneHeldOwnerRules(root: string, now: Date): Promise<void> {
  const files = await heldRuleFiles(root);
  const closed = files
    .filter((entry) => entry.closed !== undefined)
    .sort((left, right) => right.closed!.at.localeCompare(left.closed!.at));
  for (const [index, entry] of closed.entries())
    if (
      index >= MAXIMUM_CLOSED_RULES ||
      now.getTime() >= Date.parse(entry.closed!.at) + HELD_DAYS * DAY_MILLISECONDS
    )
      await rm(resolve(root, HELD_RULES_ROOT, `${entry.captureId}.json`), { force: true });
  for (const entry of files.filter((rule) => rule.closed === undefined)) {
    const name = `${entry.captureId}.json`;
    if (entry.removeAfter !== undefined) {
      if (now.getTime() >= Date.parse(entry.removeAfter))
        await rm(resolve(root, HELD_RULES_ROOT, name), { force: true });
      continue;
    }
    const held = Date.parse(heldSince(entry));
    if (now.getTime() < held + (HELD_DAYS - LEAVING_DAYS) * DAY_MILLISECONDS) continue;
    await writePrivate(root, HELD_RULES_ROOT, name, {
      ...entry,
      removeAfter: new Date(
        Math.max(
          held + HELD_DAYS * DAY_MILLISECONDS,
          now.getTime() + LEAVING_DAYS * DAY_MILLISECONDS,
        ),
      ).toISOString(),
    } satisfies HeldCapture);
  }
  await holdWaitingRules(root, now);
}

/** Clears the held item a stored rule answers: the one with its title and its text. */
export async function clearHeldOwnerRule(root: string, stored: ProposedOwnerRule): Promise<void> {
  await rm(resolve(root, HELD_RULES_ROOT, `${heldText(stored).captureId}.json`), { force: true });
}

/** The held rule a review judged, closed with its reason or marked as reviewed and left held. */
export async function recordHeldOwnerRuleReview(
  root: string,
  captureId: string,
  review: Pick<HeldCapture, "closed" | "reviewed">,
): Promise<void> {
  const entry = (await heldRules(root)).find((rule) => rule.captureId === captureId);
  // Stored, dismissed, or removed while the review ran: nothing is left to record it on.
  if (entry === undefined) return;
  const { reviewed: _reviewed, removeAfter: _removeAfter, ...rest } = entry;
  await writePrivate(
    root,
    HELD_RULES_ROOT,
    `${captureId}.json`,
    (review.closed === undefined
      ? { ...entry, reviewed: review.reviewed! }
      : { ...rest, closed: review.closed }) satisfies HeldCapture,
  );
}

/** The held rules still held, for a review to judge; the queue's held requests are not rules yet. */
export function readHeldOwnerRules(root: string): Promise<HeldCapture[]> {
  return heldRules(root);
}

/** What reviews closed, newest first: no Lervo debt, kept 30 days as the record of why (ADR-0710). */
export async function readClosedHeldCaptures(root: string): Promise<HeldCapture[]> {
  const [state, files] = await Promise.all([
    readInstructionCaptureState(root),
    heldRuleFiles(root),
  ]);
  return [...(state.closed ?? []), ...files.filter((rule) => rule.closed !== undefined)]
    .filter((entry) => entry.closed !== undefined)
    .sort((left, right) => right.closed!.at.localeCompare(left.closed!.at));
}

/** The close a rule with this text already has, or null while it is not closed. */
export async function heldOwnerRuleClosure(
  root: string,
  proposed: ProposedOwnerRule,
): Promise<NonNullable<HeldCapture["closed"]> | null> {
  const { captureId } = heldText(proposed);
  return (await heldRuleFiles(root)).find((rule) => rule.captureId === captureId)?.closed ?? null;
}

/** Shown while no more rules can be held, so one that waits for room never waits unseen. */
function fullNotice(rules: readonly HeldCapture[]): HeldCapture[] {
  if (rules.length < MAXIMUM_HELD_RULES) return [];
  return [
    {
      captureId: stableId("kcap", { heldRules: "full" }),
      kind: "owner_words_unmatched",
      source: "terminal_prompt",
      title: `${rules.length} unconfirmed rules are held; there is no room for another`,
      statement:
        "A further rule is refused, or waits in the queue, until one of these is stored or dismissed. None is dropped.",
      subjectKey: null,
      summaryHash: sha256("held_rules_full"),
      capturedAt: rules
        .map((rule) => rule.capturedAt)
        .sort()
        .at(-1)!,
      reasonIds: ["held_rules_full"],
    },
  ];
}

/** A queued request no cycle assesses: unchecked, or settled and waiting for room to be held. */
const shownAsHeld = (capture: QueuedInstructionCapture): boolean =>
  (capture.retained === true && capture.ownerVerified !== true) ||
  capture.waitsForRoom !== undefined;

/**
 * Everything capture holds and has not stored, oldest first: what cycles hold, unconfirmed rules,
 * and requests an earlier release queued without checking the owner's words.
 */
export function heldCaptures(
  stateHeld: readonly HeldCapture[],
  rules: readonly HeldCapture[],
  queued: readonly QueuedInstructionCapture[],
): HeldCapture[] {
  return [
    ...stateHeld,
    ...rules,
    ...fullNotice(rules),
    ...queued.filter(shownAsHeld).map((capture): HeldCapture => ({
      captureId: capture.captureId,
      kind: "owner_words_unmatched",
      source: capture.source,
      title:
        capture.waitsForRoom !== undefined && capture.proposedRule !== undefined
          ? capture.proposedRule.title
          : `A rule an agent submitted on ${capture.enqueuedAt.slice(0, 10)}, before owner words were checked`,
      statement: boundedStatement(capture.proposedRule?.statement ?? capture.ownerTurn),
      subjectKey: null,
      summaryHash: capture.promptDigest,
      capturedAt: capture.enqueuedAt,
      reasonIds:
        capture.waitsForRoom === undefined
          ? ["submitted_before_owner_words_check"]
          : [capture.waitsForRoom, "held_rules_full"],
      ...(capture.restates === undefined ? {} : { restates: capture.restates }),
    })),
  ].sort((left, right) => left.capturedAt.localeCompare(right.capturedAt));
}

/** `heldCaptures` as the files hold them now; one source that does not read fails the whole. */
export async function readHeldCaptures(root: string): Promise<HeldCapture[]> {
  const [state, rules, queued] = await Promise.all([
    readInstructionCaptureState(root),
    heldRules(root),
    listQueuedInstructionCaptures(root),
  ]);
  return heldCaptures(state.held, rules, queued);
}

/**
 * ADR-0710: brings back an item a review closed, so a wrong close is never final. It is held again
 * for another 30 days from `now`, and no review closes it again. `false` when none was closed.
 */
export async function reopenClosedHeldCapture(
  root: string,
  captureId: string,
  now: Date,
): Promise<boolean> {
  const entry = (await heldRuleFiles(root)).find(
    (rule) => rule.captureId === captureId && rule.closed !== undefined,
  );
  if (entry === undefined) return reopenClosedStateCapture(root, captureId, now);
  const { closed: _closed, reviewed: _reviewed, ...rest } = entry;
  // `capturedAt` stays when the owner's words were first captured; the 30 days start again here.
  await writePrivate(root, HELD_RULES_ROOT, `${captureId}.json`, {
    ...rest,
    reopenedAt: now.toISOString(),
  } satisfies HeldCapture);
  return true;
}

/** Removes one held item, wherever it is held; `false` when nothing was. */
export async function dismissHeldCapture(
  root: string,
  captureId: string,
  now: Date,
): Promise<boolean> {
  if ((await heldRules(root)).some((entry) => entry.captureId === captureId)) {
    await rm(resolve(root, HELD_RULES_ROOT, `${captureId}.json`), { force: true });
    await holdWaitingRules(root, now);
    return true;
  }
  if (
    (await listQueuedInstructionCaptures(root)).some(
      (capture) => capture.captureId === captureId && shownAsHeld(capture),
    )
  ) {
    await removeQueuedInstructionCapture(root, captureId);
    return true;
  }
  return dismissStateHeldCapture(root, captureId, now);
}

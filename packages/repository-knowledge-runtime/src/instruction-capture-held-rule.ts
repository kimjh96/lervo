// Owner rules an agent submitted that the owner's words did not confirm. Nothing is in force, and
// nothing is dropped without a word: each stays visible in attention and in
// `lervo knowledge instruction capture` until it is stored or dismissed. One private file each, so a
// capture cycle that rewrites its own state never loses one.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, stableId } from "@lervo/repository-knowledge";

import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import {
  listQueuedInstructionCaptures,
  removeQueuedInstructionCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import {
  dismissHeldCapture as dismissStateHeldCapture,
  readInstructionCaptureState,
  type HeldCapture,
} from "./instruction-capture-state.js";
import {
  readUncapturedOwnerTurns,
  removeUncapturedOwnerTurn,
} from "./instruction-capture-uncaptured.js";

const HELD_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/held-rules`;
const NAME = /^kcap_[a-f0-9]{24}\.json$/u;
const MAXIMUM_HELD_RULES = 64;
const MAXIMUM_STATEMENT_BYTES = 4 * 1024;
const MAXIMUM_TITLE_CHARACTERS = 160;

/** The rule an agent asked for: its normalized text, or the request when none was written. */
export interface ProposedOwnerRule {
  title: string;
  statement: string;
}

/** A request's first line and its text, for a rule no model has normalized. */
export function proposedOwnerRule(request: string): ProposedOwnerRule {
  const text = request.trim();
  return {
    title: text.split("\n", 1)[0]!.slice(0, MAXIMUM_TITLE_CHARACTERS),
    statement: text,
  };
}

/** The start of a text within a byte bound, without splitting a character. */
function boundedHead(text: string, maximumBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= maximumBytes) return text;
  let end = maximumBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();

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

async function heldRules(root: string): Promise<HeldCapture[]> {
  let names: string[];
  try {
    names = (await readdir(resolve(root, HELD_ROOT))).filter((name) => NAME.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const held: HeldCapture[] = [];
  for (const name of names) {
    const rule = heldRule(await readPrivate(resolve(root, HELD_ROOT, name)));
    if (rule !== null && `${rule.captureId}.json` === name) held.push(rule);
  }
  return held;
}

/** A rule as it is held: its bounded text and the item ID that text names. */
function heldText(proposed: ProposedOwnerRule): ProposedOwnerRule & { captureId: string } {
  const title = collapsed(proposed.title).slice(0, MAXIMUM_TITLE_CHARACTERS);
  const statement = boundedHead(proposed.statement, MAXIMUM_STATEMENT_BYTES);
  const captureId = stableId("kcap", { heldRule: { title, statement: collapsed(statement) } });
  return { title, statement, captureId };
}

/**
 * Holds one unconfirmed rule; the same text again is the same item. `null` when 64 are held, so the
 * caller says it was not kept instead of one being dropped for it.
 */
export async function holdOwnerRule(
  root: string,
  input: { proposed: ProposedOwnerRule; reasonIds: readonly string[]; now: Date },
): Promise<string | null> {
  const { title, statement, captureId } = heldText(input.proposed);
  const held = await heldRules(root);
  const known = held.find((entry) => entry.captureId === captureId);
  if (known === undefined && held.length >= MAXIMUM_HELD_RULES) return null;
  const entry: HeldCapture = {
    captureId,
    kind: "owner_words_unmatched",
    source: "terminal_prompt",
    title: title === "" ? "Owner rule" : title,
    statement,
    subjectKey: null,
    summaryHash: sha256(`${title}\0${statement}`),
    capturedAt: known?.capturedAt ?? input.now.toISOString(),
    reasonIds: [...new Set(input.reasonIds)].sort().slice(0, 8),
  };
  await writePrivate(root, HELD_ROOT, `${captureId}.json`, entry);
  return captureId;
}

/** Clears the held item a stored rule answers: the one with its title and its text. */
export async function clearHeldOwnerRule(root: string, stored: ProposedOwnerRule): Promise<void> {
  await rm(resolve(root, HELD_ROOT, `${heldText(stored).captureId}.json`), { force: true });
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

const uncheckedRequest = (capture: QueuedInstructionCapture): boolean =>
  capture.retained === true && capture.ownerVerified !== true;

/**
 * Everything capture holds and has not stored, oldest first: what cycles hold, unconfirmed rules,
 * messages not taken as the owner's words, and requests an earlier release queued without checking
 * the owner's words.
 */
export async function readHeldCaptures(root: string): Promise<HeldCapture[]> {
  const [state, rules, uncaptured, queued] = await Promise.all([
    readInstructionCaptureState(root),
    heldRules(root),
    readUncapturedOwnerTurns(root),
    listQueuedInstructionCaptures(root),
  ]);
  return [
    ...state.held,
    ...rules,
    ...fullNotice(rules),
    ...uncaptured,
    ...queued.filter(uncheckedRequest).map((capture): HeldCapture => ({
      captureId: capture.captureId,
      kind: "owner_words_unmatched",
      source: capture.source,
      title: `A rule an agent submitted on ${capture.enqueuedAt.slice(0, 10)}, before owner words were checked`,
      statement: boundedHead(capture.ownerTurn, MAXIMUM_STATEMENT_BYTES),
      subjectKey: null,
      summaryHash: capture.promptDigest,
      capturedAt: capture.enqueuedAt,
      reasonIds: ["submitted_before_owner_words_check"],
    })),
  ].sort((left, right) => left.capturedAt.localeCompare(right.capturedAt));
}

/** Removes one held item, wherever it is held; `false` when nothing was. */
export async function dismissHeldCapture(
  root: string,
  captureId: string,
  now: Date,
): Promise<boolean> {
  if ((await heldRules(root)).some((entry) => entry.captureId === captureId)) {
    await rm(resolve(root, HELD_ROOT, `${captureId}.json`), { force: true });
    return true;
  }
  if (await removeUncapturedOwnerTurn(root, captureId)) return true;
  if (
    (await listQueuedInstructionCaptures(root)).some(
      (capture) => capture.captureId === captureId && uncheckedRequest(capture),
    )
  ) {
    await removeQueuedInstructionCapture(root, captureId);
    return true;
  }
  return dismissStateHeldCapture(root, captureId, now);
}

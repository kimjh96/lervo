// Messages whose words could not be taken as the owner's: too large, or around a pasted room message
// whose end is missing. Nothing of them becomes a rule, and each is counted where the owner sees it.
// One private file per reason and day; none of a message's text is kept.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, stableId } from "@lervo/repository-knowledge";

import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import type { HeldCapture } from "./instruction-capture-state.js";

export type UncapturedOwnerTurnReason = "owner_turn_too_large" | "owner_words_unclear";

const UNCAPTURED_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/uncaptured`;
const NAME = /^kcap_[a-f0-9]{24}\.json$/u;
const RETENTION_MILLISECONDS = 30 * 24 * 3_600_000;

interface UncapturedRecord {
  captureId: string;
  reason: UncapturedOwnerTurnReason;
  count: number;
  firstAt: string;
}

function record(value: unknown): UncapturedRecord | null {
  const item = value as Partial<UncapturedRecord> | null;
  return item !== null &&
    typeof item === "object" &&
    typeof item.captureId === "string" &&
    (item.reason === "owner_turn_too_large" || item.reason === "owner_words_unclear") &&
    Number.isSafeInteger(item.count) &&
    typeof item.firstAt === "string"
    ? (item as UncapturedRecord)
    : null;
}

async function records(root: string): Promise<UncapturedRecord[]> {
  let names: string[];
  try {
    names = (await readdir(resolve(root, UNCAPTURED_ROOT))).filter((name) => NAME.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const read = await Promise.all(
    names.map(async (name) => record(await readPrivate(resolve(root, UNCAPTURED_ROOT, name)))),
  );
  return read.filter((item) => item !== null);
}

/** Counts one message that was not taken, or not all of it, as the owner's words. */
export async function noteUncapturedOwnerTurn(
  root: string,
  reason: UncapturedOwnerTurnReason,
  now: Date,
): Promise<void> {
  const known = await records(root);
  for (const item of known)
    if (now.getTime() - Date.parse(item.firstAt) > RETENTION_MILLISECONDS)
      await removeUncapturedOwnerTurn(root, item.captureId);
  const captureId = stableId("kcap", { uncaptured: reason, day: now.toISOString().slice(0, 10) });
  const earlier = known.find((item) => item.captureId === captureId);
  await writePrivate(root, UNCAPTURED_ROOT, `${captureId}.json`, {
    captureId,
    reason,
    count: (earlier?.count ?? 0) + 1,
    firstAt: earlier?.firstAt ?? now.toISOString(),
  } satisfies UncapturedRecord);
}

const REASONS: Record<UncapturedOwnerTurnReason, { title: string; statement: string }> = {
  owner_turn_too_large: {
    title: "over 16 KB",
    statement:
      "A message this long is not kept, so no rule can come from it. Say a rule in a message of its own.",
  },
  owner_words_unclear: {
    title: "with a pasted room message that is cut off",
    statement:
      "What follows a pasted room message without its end may be the owner's words or the pasted ones, so it was left out. Say a rule in a message of its own.",
  },
};

export async function readUncapturedOwnerTurns(root: string): Promise<HeldCapture[]> {
  return (await records(root)).map((item) => ({
    captureId: item.captureId,
    kind: "owner_turn_not_captured",
    source: "terminal_prompt",
    title: `${item.count === 1 ? "1 message" : `${item.count} messages`} ${REASONS[item.reason].title}`,
    statement: REASONS[item.reason].statement,
    subjectKey: null,
    summaryHash: sha256(`${item.reason}\0${item.count}`),
    capturedAt: item.firstAt,
    reasonIds: [item.reason],
  }));
}

/** Removes one; `false` when there is none. */
export async function removeUncapturedOwnerTurn(root: string, captureId: string): Promise<boolean> {
  if (!(await records(root)).some((item) => item.captureId === captureId)) return false;
  await rm(resolve(root, UNCAPTURED_ROOT, `${captureId}.json`), { force: true });
  return true;
}

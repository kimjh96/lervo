// The owner's words that wait until the app says their agent got them (ADR-0700). Only then are they
// queued for the owner's rules: words no agent got are never queued, so nothing has to be taken out
// while the knowledge cycle reads the queue.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** Everything the capture queue takes, read when the owner sent them. */
export interface HeldOwnerWords {
  readonly messageId: string;
  readonly repositoryRoot: string;
  readonly provider: "claude" | "codex";
  readonly ownerTurn: string;
  readonly precedingAgentTurn: string | null;
  readonly addressedAgentId: string | null;
  readonly keptAt: string;
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** An app says within moments whether a message reached its agent; older words are given up. */
const HELD_FOR_MS = 7 * 24 * 60 * 60_000;
const MAX_HELD = 64;

export function heldOwnerWordsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "owner-words.json");
}

async function read(path: string): Promise<HeldOwnerWords[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return [];
  const held = file.status === "read" ? (file.value as { held?: unknown } | null)?.held : null;
  if (!Array.isArray(held)) throw new Error("The owner's held words could not be read.");
  return held as HeldOwnerWords[];
}

function change(path: string, next: (held: HeldOwnerWords[]) => HeldOwnerWords[]): Promise<void> {
  return withPrivateFileLock(path, async () => {
    const before = await read(path);
    const after = next(before);
    if (after !== before) await writePrivateJsonFile(path, { schemaVersion: 1, held: after });
  });
}

/** Holds them until the app says how the message went; the oldest go past the bound. */
export async function holdOwnerWords(
  path: string,
  words: HeldOwnerWords,
  now: Date,
): Promise<void> {
  const since = now.getTime() - HELD_FOR_MS;
  await change(path, (held) =>
    [
      ...held.filter(
        ({ messageId, keptAt }) => messageId !== words.messageId && Date.parse(keptAt) >= since,
      ),
      words,
    ].slice(-MAX_HELD),
  );
}

export async function heldOwnerWordsOf(
  path: string,
  messageId: string,
): Promise<HeldOwnerWords | null> {
  return (await read(path)).find((words) => words.messageId === messageId) ?? null;
}

export async function forgetOwnerWords(path: string, messageId: string): Promise<void> {
  await change(path, (held) =>
    held.some((words) => words.messageId === messageId)
      ? held.filter((words) => words.messageId !== messageId)
      : held,
  );
}

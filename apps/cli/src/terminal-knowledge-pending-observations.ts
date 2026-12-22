// The deliveries whose arrival in the model's context is not checked yet (delivery, "Observing
// injection and use"): one private file each, so two hooks that answer at once never overwrite each
// other's, and a long turn loses none. The hook that records a delivery writes its file, and the
// observer that settles it removes the file; nothing else changes one (ADR-0900).
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { knowledgeDeliveryStateDirectory } from "./terminal-knowledge-session.js";

export interface PendingKnowledgeObservation {
  turnDigest: string;
  version: number;
  /** When the delivery was made; one the transcript never grows past is settled a day later. */
  deliveredAt: string;
  /** The transcript size when the hook answered; what the model received is written after it. */
  transcriptOffset: number;
  /** Each loaded rule and the content hash of the text delivered. */
  rules: { ruleId: string; contentHash: string }[];
  /** Each loaded memory entry, its content hash, and whether its subject or text went (ADR-0693). */
  memory?: { itemId: string; contentHash: string; form: "subject" | "text" }[];
}

/** Where a delivery is checked: its session's transcript, and the store after it was recorded. */
export interface KnowledgeObservationTarget {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptPath: string;
  /** The knowledge store's newest sequence before the delivery; its observation comes later. */
  storeSeq: number;
}

/** One waiting delivery and the file that holds it. */
export interface WaitingKnowledgeObservation extends KnowledgeObservationTarget {
  name: string;
  pending: PendingKnowledgeObservation;
}

/**
 * Waiting deliveries per checkout. Each observer run empties the folder, so only one that keeps
 * failing or never starts reaches this; the oldest then go, and stay without an observation.
 */
export const MAXIMUM_WAITING_OBSERVATIONS = 2048;

const FOLDER = "pending";
const NAME = /^\d{15}-[0-9a-f-]{36}\.json$/u;
const MAXIMUM_BYTES = 256 * 1024;

/** The folder of waiting deliveries, never a link; null when absent and `create` is false. */
async function pendingDirectory(root: string, create: boolean): Promise<string | null> {
  const parent = await knowledgeDeliveryStateDirectory(root, create);
  if (parent === null) return null;
  const directory = resolve(parent, FOLDER);
  if (create)
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  const stats = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) return null;
  if (!stats.isDirectory()) throw new Error("Unsafe pending knowledge observation directory.");
  return directory;
}

/** The waiting files' names, oldest delivery first. */
const waitingNames = async (directory: string) =>
  (await readdir(directory)).filter((name) => NAME.test(name)).sort();

/**
 * Keeps a delivery to observe; one that loaded no rule and no memory has nothing to observe. The
 * file is not synced to disk: a power cut can lose it, which leaves that delivery unobserved.
 */
export async function keepPendingKnowledgeObservation(
  root: string,
  target: KnowledgeObservationTarget,
  pending: PendingKnowledgeObservation,
): Promise<void> {
  if (pending.rules.length === 0 && (pending.memory?.length ?? 0) === 0) return;
  const directory = (await pendingDirectory(root, true))!;
  const at = String(Date.parse(pending.deliveredAt)).padStart(15, "0");
  const path = resolve(directory, `${at}-${randomUUID()}.json`);
  const temporary = `${path}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ ...target, pending })}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  const names = await waitingNames(directory);
  for (const name of names.slice(0, Math.max(0, names.length - MAXIMUM_WAITING_OBSERVATIONS)))
    await rm(resolve(directory, name), { force: true });
}

function isPending(value: unknown): value is PendingKnowledgeObservation {
  const entry = value as Partial<PendingKnowledgeObservation> | null | undefined;
  return (
    typeof entry?.turnDigest === "string" &&
    Number.isSafeInteger(entry.version) &&
    typeof entry.deliveredAt === "string" &&
    !Number.isNaN(Date.parse(entry.deliveredAt)) &&
    Number.isSafeInteger(entry.transcriptOffset) &&
    Array.isArray(entry.rules) &&
    entry.rules.every(
      (rule) => typeof rule?.ruleId === "string" && typeof rule.contentHash === "string",
    ) &&
    (entry.memory === undefined ||
      (Array.isArray(entry.memory) &&
        entry.memory.every(
          (item) =>
            typeof item?.itemId === "string" &&
            typeof item.contentHash === "string" &&
            (item.form === "subject" || item.form === "text"),
        )))
  );
}

/** The waiting delivery one file holds; throws when it does not read as one. */
async function readWaiting(path: string, name: string): Promise<WaitingKnowledgeObservation> {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size > MAXIMUM_BYTES)
    throw new Error("A pending knowledge observation is not a readable file.");
  const value = JSON.parse(await readFile(path, "utf8")) as Partial<WaitingKnowledgeObservation>;
  if (
    typeof value?.provider !== "string" ||
    typeof value.providerSessionId !== "string" ||
    typeof value.transcriptPath !== "string" ||
    !Number.isSafeInteger(value.storeSeq) ||
    !isPending(value.pending)
  )
    throw new Error("A pending knowledge observation does not read.");
  return { ...(value as WaitingKnowledgeObservation), name };
}

/** Every delivery still to observe, oldest first, and each file that did not read, with why. */
export async function listPendingKnowledgeObservations(root: string): Promise<{
  waiting: WaitingKnowledgeObservation[];
  unreadable: { name: string; at: number; error: unknown }[];
}> {
  const directory = await pendingDirectory(root, false);
  const waiting: WaitingKnowledgeObservation[] = [];
  const unreadable: { name: string; at: number; error: unknown }[] = [];
  if (directory === null) return { waiting, unreadable };
  for (const name of await waitingNames(directory))
    try {
      waiting.push(await readWaiting(resolve(directory, name), name));
    } catch (error) {
      // Another observer settled it between the listing and the read.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      unreadable.push({ name, at: Number(name.slice(0, 15)), error });
    }
  return { waiting, unreadable };
}

/** Removes deliveries that are settled, or files given up on, by name. */
export async function removePendingKnowledgeObservations(
  root: string,
  names: readonly string[],
): Promise<void> {
  const directory = await pendingDirectory(root, false);
  if (directory === null) return;
  for (const name of names) await rm(resolve(directory, name), { force: true });
}

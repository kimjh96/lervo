// Work an agent sent to a conversation a teammate already leads, waiting for the sender's turn to
// end (ADR-0657): host-local, owner-only state beside the pending starts. Each holds the request
// until the core delivers it to the lead; then nothing holds it but the provider's transcript.
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withRoomSendsLock } from "./room-sends-lock.js";

/** The sends kept at once; the oldest is dropped past it. */
export const PENDING_SEND_LIMIT = 16;
/** How long a send waits for its sender's turn to end before it is dropped. */
export const PENDING_SEND_MS = 60 * 60 * 1000;
/** How much work one agent may send in an hour: a backstop against a runaway loop, not a gate. */
export const AGENT_SENDS_PER_HOUR = 24;
/**
 * How many sends in a row may pass between two conversations one agent leads, with no other
 * agent's send into either between them: a backstop against the two sessions waking each other
 * without end (ADR-0670), not a gate.
 */
export const SELF_SEND_CHAIN_LIMIT = 3;
const HOUR_MS = 60 * 60 * 1000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

export interface PendingSend {
  readonly sendId: string;
  /** The conversation the work goes to, and its lead, who receives it. */
  readonly workspaceId: string;
  readonly agentId: string;
  /** The lead's session there, or null when it has none the core knows. */
  readonly sessionId: string | null;
  /** The conversation's title, as its line in the sender's conversation names it. */
  readonly title: string;
  readonly sentBy: string;
  readonly text: string;
  readonly preparedAt: string;
  /**
   * The sender's own conversation, when the sender also leads the one the work goes to: the
   * delivery names it by how the two relate, since the work comes from the lead's other session
   * (ADR-0670). It lives only as long as the pending send.
   */
  readonly from?: {
    readonly workspaceId: string;
    readonly title: string;
    /** Where it sits for the receiving conversation: its sub-conversation, its parent, or neither. */
    readonly relation: SendRelation;
  };
}

/** How the conversation a lead sends from relates to the one it sends to (ADR-0666, ADR-0670). */
export type SendRelation = "sub" | "parent" | "own";
const RELATIONS: readonly unknown[] = ["sub", "parent", "own"] satisfies SendRelation[];

/** The `agentId` of an entry that records an owner's turn, not a send. */
const OWNER_TURN = "owner";

/** One send of the past hour, or the owner's latest turn in a conversation, for the backstops. */
interface SentEntry {
  readonly agentId: string;
  readonly at: string;
  /** The conversation the send went to; absent in entries from before ADR-0670. */
  readonly to?: string;
  /** The sender's conversation, when the sender also led the one it went to. */
  readonly selfFrom?: string;
}

interface SendsFile {
  readonly sends: PendingSend[];
  /** When each agent sent, within the last hour, for the backstops. */
  readonly sent: SentEntry[];
}

/** Where pending sends live: beside the hosted launch records. */
export function pendingSendsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "room-sends.json");
}

function isSend(value: unknown): value is PendingSend {
  const send = value as Partial<PendingSend> | null;
  return (
    typeof send?.sendId === "string" &&
    typeof send.workspaceId === "string" &&
    typeof send.agentId === "string" &&
    (send.sessionId === null || typeof send.sessionId === "string") &&
    typeof send.title === "string" &&
    typeof send.sentBy === "string" &&
    typeof send.text === "string" &&
    typeof send.preparedAt === "string" &&
    (send.from === undefined ||
      (typeof send.from?.workspaceId === "string" && typeof send.from.title === "string"))
  );
}

/** A relation a later CLI may add reads as `own`, so its send is delivered, not dropped. */
function knownRelation(send: PendingSend): PendingSend {
  return send.from === undefined || RELATIONS.includes(send.from.relation)
    ? send
    : { ...send, from: { ...send.from, relation: "own" } };
}

const optionalString = (value: unknown) => value === undefined || typeof value === "string";

function isSentEntry(value: unknown): value is SentEntry {
  const entry = value as Partial<SentEntry> | null;
  return (
    typeof entry?.agentId === "string" &&
    typeof entry.at === "string" &&
    optionalString(entry.to) &&
    optionalString(entry.selfFrom)
  );
}

const within = (at: string, now: Date, ms: number) => now.getTime() - Date.parse(at) < ms;

async function readSends(path: string, now: Date): Promise<SendsFile> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status !== "read") return { sends: [], sent: [] };
  const value = file.value as { sends?: unknown; sent?: unknown };
  const sends = (Array.isArray(value.sends) ? value.sends.filter(isSend) : [])
    .filter((send) => within(send.preparedAt, now, PENDING_SEND_MS))
    .map(knownRelation);
  const sent = (Array.isArray(value.sent) ? value.sent : []).filter(
    (entry): entry is SentEntry => isSentEntry(entry) && within(entry.at, now, HOUR_MS),
  );
  return { sends, sent };
}

async function writeSends(path: string, file: SendsFile): Promise<void> {
  await writePrivateJsonFile(path, { schemaVersion: 1, ...file });
}

/**
 * Adds a send, keeping the newest {@link PENDING_SEND_LIMIT}. It refuses past
 * {@link AGENT_SENDS_PER_HOUR} sends of one agent in an hour by returning null. Like every writer
 * of the file, it reads and rewrites it under the lock.
 */
export function recordPendingSend(
  path: string,
  send: Omit<PendingSend, "sendId" | "preparedAt">,
  now = new Date(),
): Promise<PendingSend | null> {
  return withRoomSendsLock(path, () => appendPendingSend(path, send, now));
}

async function appendPendingSend(
  path: string,
  send: Omit<PendingSend, "sendId" | "preparedAt">,
  now: Date,
): Promise<PendingSend | null> {
  const file = await readSends(path, now);
  if (file.sent.filter((entry) => entry.agentId === send.sentBy).length >= AGENT_SENDS_PER_HOUR)
    return null;
  const recorded: PendingSend = {
    ...send,
    sendId: `snd_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
    preparedAt: now.toISOString(),
  };
  const entry: SentEntry = {
    agentId: send.sentBy,
    at: recorded.preparedAt,
    to: send.workspaceId,
    ...(send.from === undefined ? {} : { selfFrom: send.from.workspaceId }),
  };
  await writeSends(path, {
    sends: [...file.sends, recorded].slice(-PENDING_SEND_LIMIT),
    sent: [...file.sent, entry],
  });
  return recorded;
}

/**
 * How many sends in a row, within the past hour, `agentId` made between conversations it leads,
 * across all of them, so a cycle through three or more counts as one run. The run ends at the
 * newest send another agent made, or the owner's newest turn, in any conversation the agent's
 * sends of the hour or the send at hand touch. Other entries are passed over.
 */
export async function selfSendChain(
  path: string,
  agentId: string,
  conversations: { readonly from: string; readonly to: string },
  now = new Date(),
): Promise<number> {
  const { sent } = await readSends(path, now);
  const own = (entry: SentEntry) =>
    entry.agentId === agentId && entry.selfFrom !== undefined && entry.to !== undefined;
  const touched = new Set([conversations.from, conversations.to]);
  for (const entry of sent.filter(own))
    touched.add(entry.to as string).add(entry.selfFrom as string);
  let chain = 0;
  for (const entry of sent.toReversed()) {
    if (own(entry)) chain += 1;
    else if (entry.to !== undefined && touched.has(entry.to)) break;
  }
  return chain;
}

/**
 * Records that the owner spoke in `workspaceId`, which ends any lead's run of sends that reaches
 * it. Only the newest such entry per conversation is kept, so the file stays bounded.
 */
export function recordOwnerTurn(
  path: string,
  workspaceId: string,
  now = new Date(),
): Promise<void> {
  return withRoomSendsLock(path, async () => {
    const file = await readSends(path, now);
    const sent = file.sent.filter(
      (entry) => !(entry.agentId === OWNER_TURN && entry.to === workspaceId),
    );
    await writeSends(path, {
      ...file,
      sent: [...sent, { agentId: OWNER_TURN, at: now.toISOString(), to: workspaceId }],
    });
  });
}

/** The sends `agentId` made that still wait, oldest first, for its turn's end to deliver. */
export async function pendingSendsOf(
  path: string,
  agentId: string,
  now = new Date(),
): Promise<PendingSend[]> {
  return (await readSends(path, now)).sends.filter((send) => send.sentBy === agentId);
}

/** Drops a send once the core delivered it. */
export function dropPendingSend(path: string, sendId: string, now = new Date()): Promise<void> {
  return withRoomSendsLock(path, async () => {
    const file = await readSends(path, now);
    const sends = file.sends.filter((send) => send.sendId !== sendId);
    if (sends.length !== file.sends.length) await writeSends(path, { ...file, sends });
  });
}

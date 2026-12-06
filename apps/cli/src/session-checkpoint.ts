// Where a session left off (ADR-0726 decision 0): written mechanically from its transcript at
// `PreCompact` and at each `Stop`, so a compacted or new session of the same agent can pick up the
// step it was on. No AI reads anything here. Checkpoints are private host state beside the launch
// records, one file per session, overwritten each time.
import { readdir, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { readEnvelope } from "./room-envelope.js";
import { messageLanguage, RESUME_WORDS, type ResumeLanguage } from "./session-resume-words.js";

export const CHECKPOINT_MESSAGE_CHARACTERS = 600;
export const CHECKPOINT_COMMANDS = 5;
export const CHECKPOINT_COMMAND_CHARACTERS = 120;
const CHECKPOINT_BACKGROUND = 5;
const CHECKPOINT_RECORDS = 8;
const CHECKPOINT_FILE_BYTES = 16 * 1024;
/**
 * A session is live while its `SessionEnd` has not been recorded and its last checkpoint is this
 * recent; one that ended without `SessionEnd`, such as a crash, stops counting as live after it.
 */
export const LIVE_SESSION_MS = 2 * 60 * 60 * 1000;
/** A checkpoint whose session has not written one for this long is removed. */
const CHECKPOINT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const WORK_ITEM = /\bpli_[0-9a-f]{24}\b/gu;
const BACKGROUND_STARTED = /running in background with ID: ?([A-Za-z0-9_-]+)/u;

export interface SessionCheckpointCommand {
  readonly text: string;
  readonly status: "running" | "succeeded" | "failed";
}

export interface SessionCheckpoint {
  readonly schemaVersion: 1;
  readonly provider: "claude" | "codex";
  readonly sessionId: string;
  readonly agentId: string | null;
  /** The checkout the session ran in, so a new session there finds it. */
  readonly worktree: string;
  readonly at: string;
  readonly trigger: "stop" | "pre_compact";
  readonly lastMessage: string | null;
  readonly commands: readonly SessionCheckpointCommand[];
  /** Commands started in the background; whether each still runs is not known here. */
  readonly background: readonly string[];
  /** Work records the last commands named. */
  readonly records: readonly string[];
  /**
   * The conversation's language, from the words of the newest message a person or an agent sent
   * the session; Lervo's own notices and the guidance lines it appends do not count. Absent when
   * the tail held none and no earlier checkpoint of the session noted one.
   */
  readonly language?: ResumeLanguage;
  /** When the session's `SessionEnd` was recorded; a later checkpoint of the session clears it. */
  readonly endedAt?: string;
}

/**
 * Whether the checkpoint's session may still be working. The one signal both resuming and the
 * list of the agent's other sessions use, so one session's state is never taken up by another
 * while it still runs.
 */
export function isLiveCheckpoint(checkpoint: SessionCheckpoint, now: number): boolean {
  return checkpoint.endedAt === undefined && now - Date.parse(checkpoint.at) < LIVE_SESSION_MS;
}

/** One line, at most `characters` long, ending with an ellipsis when cut. */
function cut(text: string, characters: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  const chars = [...flat];
  return chars.length <= characters ? flat : `${chars.slice(0, characters - 1).join("")}…`;
}

/**
 * The words a person or an agent wrote in a message the session received: an envelope's message
 * without Lervo's framing and guidance, or the whole text of one typed directly. None for Lervo's
 * own notices, such as "Lervo gives you this work again.", which are not the conversation's voice.
 */
function spokenWords(text: string): string | null {
  const envelope = readEnvelope(text.trim());
  const words = envelope === null ? text : envelope.from === "Lervo" ? "" : envelope.message;
  return words.trim() === "" ? null : words;
}

/** What the transcript's tail says about where the session stands. */
export function checkpointFromTranscript(
  items: readonly HostedTranscriptItem[],
): Pick<SessionCheckpoint, "lastMessage" | "commands" | "background" | "records" | "language"> {
  let lastMessage: string | null = null;
  let received: string | null = null;
  const commands: SessionCheckpointCommand[] = [];
  const background: string[] = [];
  for (const { content } of items) {
    if (content.kind === "agent_message" && content.text.trim() !== "")
      lastMessage = cut(content.text, CHECKPOINT_MESSAGE_CHARACTERS);
    if (content.kind === "user_message" || content.kind === "peer_message")
      received = spokenWords(content.text) ?? received;
    if (content.kind !== "tool_activity" || content.detail?.subject.kind !== "command") continue;
    const text = cut(content.detail.subject.text, CHECKPOINT_COMMAND_CHARACTERS);
    commands.push({ text, status: content.status });
    if (BACKGROUND_STARTED.test(content.output ?? "")) background.push(text);
  }
  const recent = commands.slice(-CHECKPOINT_COMMANDS);
  const named = items
    .slice(-40)
    .flatMap(({ content }) =>
      content.kind === "tool_activity" && content.detail?.subject.kind === "command"
        ? (content.detail.subject.text.match(WORK_ITEM) ?? [])
        : [],
    );
  return {
    lastMessage,
    commands: recent,
    background: background.slice(-CHECKPOINT_BACKGROUND),
    records: [...new Set(named)].slice(-CHECKPOINT_RECORDS),
    ...(received === null ? {} : { language: messageLanguage(received) }),
  };
}

export function sessionCheckpointDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "session-checkpoints");
}

function checkpointPath(
  directory: string,
  provider: SessionCheckpoint["provider"],
  sessionId: string,
): string {
  return resolve(directory, `${provider}-${sessionId.replace(/[^A-Za-z0-9_-]/gu, "_")}.json`);
}

/** Overwrites the session's checkpoint, and removes checkpoints no session wrote for 30 days. */
export async function writeSessionCheckpoint(
  checkpoint: SessionCheckpoint,
  directory: string = sessionCheckpointDirectory(),
): Promise<void> {
  await writePrivateJsonFile(
    checkpointPath(directory, checkpoint.provider, checkpoint.sessionId),
    checkpoint,
  );
  const now = Date.parse(checkpoint.at);
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    const path = resolve(directory, name);
    const modified = await stat(path)
      .then((found) => found.mtimeMs)
      .catch(() => now);
    if (now - modified > CHECKPOINT_RETENTION_MS) await rm(path, { force: true });
  }
}

function parsed(value: unknown): SessionCheckpoint | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Partial<SessionCheckpoint>;
  return record.schemaVersion === 1 &&
    typeof record.sessionId === "string" &&
    typeof record.worktree === "string" &&
    typeof record.at === "string" &&
    Array.isArray(record.commands) &&
    Array.isArray(record.background) &&
    Array.isArray(record.records)
    ? withKnownLanguage(record as SessionCheckpoint)
    : null;
}

/** A language this release has no words for, as a later release may write, is left out. */
function withKnownLanguage(checkpoint: SessionCheckpoint): SessionCheckpoint {
  if (checkpoint.language === undefined || Object.hasOwn(RESUME_WORDS, checkpoint.language))
    return checkpoint;
  const { language: _unknown, ...known } = checkpoint;
  return known;
}

/** Every readable checkpoint, newest first; an unreadable file is left out, never fatal. */
export async function readSessionCheckpoints(
  directory: string = sessionCheckpointDirectory(),
): Promise<SessionCheckpoint[]> {
  const found: SessionCheckpoint[] = [];
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!name.endsWith(".json")) continue;
    const read = await readPrivateJsonFile(resolve(directory, name), CHECKPOINT_FILE_BYTES);
    const checkpoint = read.status === "read" ? parsed(read.value) : null;
    if (checkpoint !== null) found.push(checkpoint);
  }
  return found.sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}

/** Records that the session ended (`SessionEnd`), so another session of its agent may resume it. */
export async function markSessionCheckpointEnded(
  provider: SessionCheckpoint["provider"],
  sessionId: string,
  at: string,
  directory: string = sessionCheckpointDirectory(),
): Promise<boolean> {
  const path = checkpointPath(directory, provider, sessionId);
  const read = await readPrivateJsonFile(path, CHECKPOINT_FILE_BYTES);
  const checkpoint = read.status === "read" ? parsed(read.value) : null;
  if (checkpoint === null) return false;
  await writePrivateJsonFile(path, { ...checkpoint, endedAt: at });
  return true;
}

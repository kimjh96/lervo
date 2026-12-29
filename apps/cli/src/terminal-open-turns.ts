import { constants } from "node:fs";
import { open, opendir, rename, rm } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";
import { forgetStoppedTurn, recordStoppedTurn } from "./terminal-stopped-turns.js";
import {
  newTranscriptStart,
  validTranscriptPosition,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";

const MAXIMUM_MARKERS = 128;
/** A turn open longer than this has expired: its session never returned (ADR-0669). */
export const OPEN_TERMINAL_TURN_EXPIRY_MS = 6 * 60 * 60 * 1000;
/**
 * An expired marker stays hidden until a prepared prompt records its expiry, and is deleted by
 * any read after this, so a repository without prompts does not keep it.
 */
const EXPIRED_MARKER_RETENTION_MS = 24 * 60 * 60 * 1000;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const EVENT = /^evt_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;

/** One fixed marker file per provider session, replaced atomically by each new prompt. */
function markerName(providerSessionDigest: string): string {
  return `ses_${providerSessionDigest.slice("sha256:".length)}.json`;
}

export interface OpenTerminalTurn {
  provider: TerminalIntegrationProvider;
  providerSessionDigest: string;
  providerTurnDigest: string | null;
  contextEventId: string;
  openedAt: string;
  transcript?: TranscriptPosition | null;
  /**
   * Where the turn judgment reads from, when it is earlier than `transcript`: the start of a turn
   * this prompt's marker replaced before any `Stop` closed it, as a prompt queued inside a turn.
   * Settlement keeps reading from `transcript`, so no range is settled twice (ADR-0744).
   */
  judgeFrom?: TranscriptPosition;
  /**
   * When the turn this prompt came inside of opened, as a background task's notification comes.
   * Absent when the prompt started its turn, and in markers written before it existed.
   */
  turnOpenedAt?: string;
  /** The transcript path when the provider had not created it yet at this prompt. */
  transcriptAbsent?: string;
  /**
   * The digest of the checkout the turn works in, so only the same checkout settles the turn when
   * no Stop hook ran. Markers written before it existed lack it.
   */
  executionRootDigest?: string;
  /**
   * The knowledge store's last event sequence at this prompt, which the turn's agent memory record
   * keeps (pli_0411f564). Absent when the prompt could not read it.
   */
  knowledgeSeqAtPrompt?: number;
  /**
   * The digest the knowledge store keeps for the session, so a turn that ends without a Stop still
   * records where its deliveries are (ADR-0898). Markers written before it existed lack it.
   */
  knowledgeSessionDigest?: string;
}

function isMarker(value: unknown): value is OpenTerminalTurn {
  if (value === null || typeof value !== "object") return false;
  const item = value as OpenTerminalTurn;
  return (
    (item.provider === "codex" || item.provider === "claude") &&
    HASH.test(item.providerSessionDigest) &&
    (item.providerTurnDigest === null || HASH.test(item.providerTurnDigest)) &&
    EVENT.test(item.contextEventId) &&
    (item.transcript === undefined ||
      item.transcript === null ||
      validTranscriptPosition(item.transcript)) &&
    (item.judgeFrom === undefined || validTranscriptPosition(item.judgeFrom)) &&
    (item.turnOpenedAt === undefined || Number.isFinite(Date.parse(item.turnOpenedAt))) &&
    (item.transcriptAbsent === undefined ||
      (typeof item.transcriptAbsent === "string" &&
        isAbsolute(item.transcriptAbsent) &&
        item.transcriptAbsent.length <= 4096 &&
        !item.transcriptAbsent.includes("\0"))) &&
    (item.executionRootDigest === undefined || HASH.test(item.executionRootDigest)) &&
    (item.knowledgeSeqAtPrompt === undefined ||
      (Number.isSafeInteger(item.knowledgeSeqAtPrompt) && item.knowledgeSeqAtPrompt >= 0)) &&
    (item.knowledgeSessionDigest === undefined || HASH.test(item.knowledgeSessionDigest)) &&
    Number.isFinite(Date.parse(item.openedAt))
  );
}

async function readMarkers(root: string, now: Date): Promise<OpenTerminalTurn[] | null> {
  return (await readAllMarkers(root, now))?.open ?? null;
}

/**
 * Every marker, split into open and expired ones. Expired markers are hidden from every binding;
 * one past the retention is deleted here.
 */
async function readAllMarkers(
  root: string,
  now: Date,
): Promise<{ open: OpenTerminalTurn[]; expired: OpenTerminalTurn[] } | null> {
  try {
    const directory = await terminalIntegrationDirectory(root, "open-turns", false);
    const entries = await opendir(directory);
    const markers: OpenTerminalTurn[] = [];
    const expired: OpenTerminalTurn[] = [];
    let count = 0;
    for await (const entry of entries) {
      if (++count > MAXIMUM_MARKERS) return null;
      if (!/^ses_[a-f0-9]{64}\.json$/u.test(entry.name) || !entry.isFile()) return null;
      const path = resolve(directory, entry.name);
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      let value: unknown;
      try {
        const bytes = Buffer.alloc(8193);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead > 8192) return null;
        value = JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
      } finally {
        await handle.close();
      }
      if (!isMarker(value) || entry.name !== markerName(value.providerSessionDigest)) return null;
      const age = now.getTime() - Date.parse(value.openedAt);
      if (age > EXPIRED_MARKER_RETENTION_MS) await rm(path, { force: true });
      else if (age > OPEN_TERMINAL_TURN_EXPIRY_MS) expired.push(value);
      else markers.push(value);
    }
    return { open: markers, expired };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { open: [], expired: [] } : null;
  }
}

/** The markers of turns that have expired, for the sweep that records them; none on failure. */
export async function expiredOpenTerminalTurns(
  root: string,
  now = new Date(),
): Promise<OpenTerminalTurn[]> {
  return (await readAllMarkers(root, now))?.expired ?? [];
}

/**
 * Removes the session's marker only while it still names `contextEventId`, whether or not the
 * turn expired, so a prompt that replaced it meanwhile keeps its own.
 */
export async function removeOpenTerminalTurn(
  root: string,
  providerSessionDigest: string,
  contextEventId: string,
  now = new Date(),
): Promise<void> {
  try {
    const markers = await readAllMarkers(root, now);
    const current = [...(markers?.open ?? []), ...(markers?.expired ?? [])].find(
      (item) => item.providerSessionDigest === providerSessionDigest,
    );
    if (current?.contextEventId !== contextEventId) return;
    const directory = await terminalIntegrationDirectory(root, "open-turns", false);
    await rm(resolve(directory, markerName(providerSessionDigest)), { force: true });
    await forgetStoppedTurn(root, contextEventId);
  } catch {
    // A marker that stays is hidden after its expiry and deleted after its retention.
  }
}

export async function singleOpenTerminalTurn(
  root: string,
  now = new Date(),
): Promise<OpenTerminalTurn | null> {
  const markers = await readMarkers(root, now);
  return markers?.length === 1 ? markers[0]! : null;
}

export async function openTerminalTurn(root: string, marker: OpenTerminalTurn): Promise<void> {
  let temporary: string | undefined;
  try {
    if (!isMarker(marker)) return;
    const directory = await terminalIntegrationDirectory(root, "open-turns", true);
    await readMarkers(root, new Date(marker.openedAt));
    temporary = resolve(
      root,
      ".lervo/state/terminal-integration",
      `.open-turn-${randomUUID()}.tmp`,
    );
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(`${JSON.stringify(marker)}\n`);
    } finally {
      await handle.close();
    }
    // A session has at most one open turn: an interrupted turn never reaches Stop, so the new
    // prompt's marker replaces the session file in one rename. A failed write keeps the old one.
    await rename(temporary, resolve(directory, markerName(marker.providerSessionDigest)));
  } catch {
    // Host-private observation must never change prompt preparation availability.
  } finally {
    if (temporary !== undefined) await rm(temporary, { force: true }).catch(() => {});
  }
}

/** The variable each provider sets in the commands its sessions run. */
export const PROVIDER_SESSION_VARIABLES = [
  ["claude", "CLAUDE_CODE_SESSION_ID"],
  ["codex", "CODEX_THREAD_ID"],
] as const;

/**
 * The open turn an agent-run query belongs to. Claude Code and Codex give every command they run
 * their own session, so the query binds to that session's marker even while other sessions have
 * turns open. A provider started inside another inherits the outer session too, so only a named
 * session with an open turn binds, and two such sessions bind nothing. Without any provider
 * session, the query binds only when exactly one turn is open.
 */
export async function queryOpenTerminalTurn(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<OpenTerminalTurn | null> {
  const named = PROVIDER_SESSION_VARIABLES.filter(([, variable]) => env[variable] !== undefined);
  if (named.length === 0) return singleOpenTerminalTurn(root, now);
  const markers: OpenTerminalTurn[] = [];
  for (const [provider, variable] of named) {
    const session = env[variable]!;
    // A named but unusable session never falls back to another provider or open turn.
    if (session.trim() === "" || session.length > 512) return null;
    const marker = await sessionOpenTerminalTurn(root, sha256(`${provider}\0${session}`), now);
    if (marker?.provider === provider) markers.push(marker);
  }
  return markers.length === 1 ? markers[0]! : null;
}

/** The open-turn marker of one session, or null when none exists or storage is unusable. */
export async function sessionOpenTerminalTurn(
  root: string,
  providerSessionDigest: string,
  now = new Date(),
): Promise<OpenTerminalTurn | null> {
  const markers = await readMarkers(root, now);
  return markers?.find((item) => item.providerSessionDigest === providerSessionDigest) ?? null;
}

/**
 * Where a new prompt's turn is judged from (ADR-0744, "A prompt inside a turn keeps the turn's
 * range"). No `Stop` closed `previous`, so its words were never judged: the new marker keeps where
 * the judgment of `previous` would have started, while both read the same transcript file and it
 * starts no later than `transcript`. A `previous` opened before its transcript existed, as at a
 * session's first prompt, started at offset 0 of the file now at that path. Otherwise the new
 * turn starts at its own prompt.
 */
function carriedJudgeFrom(
  previous: OpenTerminalTurn | null,
  transcript: TranscriptPosition | null | undefined,
): TranscriptPosition | undefined {
  if (transcript === null || transcript === undefined) return undefined;
  const start =
    previous?.judgeFrom ??
    previous?.transcript ??
    (previous?.transcriptAbsent !== undefined &&
    resolve(transcript.path) === previous.transcriptAbsent
      ? newTranscriptStart(transcript)
      : undefined);
  if (
    start === undefined ||
    start.path !== transcript.path ||
    start.device !== transcript.device ||
    start.inode !== transcript.inode ||
    start.offset >= transcript.offset
  )
    return undefined;
  return start;
}

/**
 * Says that the first `Stop` of the session's open turn came at `stoppedAt`. A marker opened after
 * that belongs to the next turn, whose `Stop` this is not. Throws when it cannot be written.
 */
export async function markTurnStopped(
  root: string,
  providerSessionDigest: string,
  stoppedAt: string,
): Promise<void> {
  const marker = await sessionOpenTerminalTurn(root, providerSessionDigest);
  if (marker === null || Date.parse(marker.openedAt) > Date.parse(stoppedAt)) return;
  await recordStoppedTurn(root, marker.contextEventId);
}

/**
 * What a new prompt's marker keeps of an unclosed `previous`: where it is judged from
 * ({@link carriedJudgeFrom}), and, unless its `Stop` came (`stopped`), when it opened, because this
 * prompt then came inside it: its words and its changes start together.
 */
export function carriedTurnStart(
  previous: OpenTerminalTurn | null,
  transcript: TranscriptPosition | null | undefined,
  stopped: boolean,
): Pick<OpenTerminalTurn, "judgeFrom" | "turnOpenedAt"> {
  const judgeFrom = carriedJudgeFrom(previous, transcript);
  if (previous === null || judgeFrom === undefined) return {};
  if (stopped) return { judgeFrom };
  return { judgeFrom, turnOpenedAt: previous.turnOpenedAt ?? previous.openedAt };
}

/**
 * When the turn a `Stop` ends began: when the turn its prompt came inside of opened, or the
 * prompt's own time. A marker of another prompt says nothing about this one.
 */
export async function turnBeganAt(
  root: string,
  providerSessionDigest: string,
  prompt: { readonly contextEventId: string; readonly preparedAt: string },
): Promise<string> {
  const marker = await sessionOpenTerminalTurn(root, providerSessionDigest);
  return marker !== null && marker.contextEventId === prompt.contextEventId
    ? (marker.turnOpenedAt ?? prompt.preparedAt)
    : prompt.preparedAt;
}

/** Removes the session marker only while it still names the closing turn's context. */
export async function closeTerminalTurn(
  root: string,
  providerSessionDigest: string,
  contextEventId: string,
  now = new Date(),
): Promise<void> {
  try {
    if (!EVENT.test(contextEventId) || !HASH.test(providerSessionDigest)) return;
    const current = await sessionOpenTerminalTurn(root, providerSessionDigest, now);
    if (current?.contextEventId !== contextEventId) return;
    const directory = await terminalIntegrationDirectory(root, "open-turns", false);
    await rm(resolve(directory, markerName(providerSessionDigest)), { force: true });
    await forgetStoppedTurn(root, contextEventId);
  } catch {
    // Unavailable marker storage means no binding, never a failed Stop.
  }
}

export function openTurnCoordinates(marker: OpenTerminalTurn): UnmanagedTerminalCoordinates {
  const suffix = marker.providerSessionDigest.slice("sha256:".length, "sha256:".length + 24);
  return {
    runId: `run_unmanaged_${suffix}`,
    sessionId: `ses_unmanaged_${suffix}`,
    providerSessionDigest: marker.providerSessionDigest,
    providerTurnDigest: marker.providerTurnDigest,
  };
}

/**
 * Where the closing turn's transcript range starts: the position recorded at its prompt, or the
 * start of a transcript that did not exist at that prompt and now exists at the same path.
 */
export function openTurnTranscriptStart(
  marker: OpenTerminalTurn,
  end: TranscriptPosition | null,
  transcriptPath: string | undefined,
): TranscriptPosition | null {
  if (marker.transcript) return marker.transcript;
  if (
    marker.transcriptAbsent === undefined ||
    end === null ||
    transcriptPath === undefined ||
    resolve(transcriptPath) !== marker.transcriptAbsent
  )
    return null;
  return newTranscriptStart(end);
}

/**
 * Where the turn judgment reads the closing turn from in `transcriptPath`: where a turn this
 * marker replaced started (`judgeFrom`), the position recorded at its prompt, or offset 0 of a
 * transcript that did not exist at that prompt, as at a session's first prompt, and that the
 * `Stop` names at the same path. Undefined when the marker gives no start in that transcript.
 */
export function openTurnJudgmentOffset(
  marker: OpenTerminalTurn | null,
  transcriptPath: string | undefined,
): number | undefined {
  const recorded = marker?.judgeFrom ?? marker?.transcript ?? undefined;
  if (recorded !== undefined) return recorded.offset;
  return marker?.transcriptAbsent !== undefined &&
    transcriptPath !== undefined &&
    resolve(transcriptPath) === marker.transcriptAbsent
    ? 0
    : undefined;
}

import { isAbsolute } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  validTranscriptPosition,
  type TranscriptPosition,
} from "./terminal-transcript-position.js";

/**
 * The open-turn marker a terminal prompt writes and its Stop removes (ADR-0669). Hooks own the
 * markers' lifecycle; the knowledge resident only reads them to see which turns run (ADR-0675).
 */
export interface OpenTerminalTurn {
  provider: TerminalIntegrationProvider;
  providerSessionDigest: string;
  providerTurnDigest: string | null;
  contextEventId: string;
  openedAt: string;
  transcript?: TranscriptPosition | null;
  /** The transcript path when the provider had not created it yet at this prompt. */
  transcriptAbsent?: string;
  /**
   * The digest of the checkout the turn works in, so only the same checkout settles the turn when
   * no Stop hook ran. Markers written before it existed lack it.
   */
  executionRootDigest?: string;
}

/** Where a repository keeps its markers, below the repository root. */
export const OPEN_TURN_MARKER_SEGMENTS = [
  ".lervo",
  "state",
  "terminal-integration",
  "open-turns",
] as const;
export const MAXIMUM_OPEN_TURN_MARKERS = 128;
export const MAXIMUM_OPEN_TURN_MARKER_BYTES = 8192;
/** A turn open longer than this has expired: its session never returned (ADR-0669). */
export const OPEN_TERMINAL_TURN_EXPIRY_MS = 6 * 60 * 60 * 1000;
export const OPEN_TURN_MARKER_NAME = /^ses_[a-f0-9]{64}\.json$/u;

const HASH = /^sha256:[a-f0-9]{64}$/u;
const EVENT = /^evt_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;

/** One fixed marker file per provider session, replaced atomically by each new prompt. */
export function openTurnMarkerName(providerSessionDigest: string): string {
  return `ses_${providerSessionDigest.slice("sha256:".length)}.json`;
}

export function isOpenTerminalTurn(value: unknown): value is OpenTerminalTurn {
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
    (item.transcriptAbsent === undefined ||
      (typeof item.transcriptAbsent === "string" &&
        isAbsolute(item.transcriptAbsent) &&
        item.transcriptAbsent.length <= 4096 &&
        !item.transcriptAbsent.includes("\0"))) &&
    (item.executionRootDigest === undefined || HASH.test(item.executionRootDigest)) &&
    Number.isFinite(Date.parse(item.openedAt))
  );
}

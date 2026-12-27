import type { ImageMark } from "@lervo/session-host-contract";
import { create } from "zustand";

import type { AttachedFile, PreparedImage } from "../../../ports";
import type { HeldStart } from "./hold-start";

/**
 * What the start screen collects. The conversation mode is not chosen here: the core uses the
 * provider's preferred conversation, and the workspace header switches it later.
 */
export interface StartDraft {
  readonly instruction: string;
  readonly repository: string;
  /** The provider the user chose last, or empty; the core's default applies when it is unknown. */
  readonly provider: string;
  /**
   * The agents the conversation starts with, the writing one first, when the person chose them;
   * absent, the project's default applies (Lervo ADE agents, "Participants and sessions").
   */
  readonly participants?: readonly string[];
}

/** Why a start failed, as the session host or the core reported it. */
export interface StartFailure {
  readonly code: string;
  readonly stage: string | null;
  /** No answer came, so the work may exist all the same. */
  readonly unconfirmed?: boolean;
}

/**
 * Why the core started the work without something, such as from the local branch because the
 * upstream could not be fetched (Lervo ADE sessions, "The workspace's base").
 */
export interface BaseNotice {
  /** The core's notice, an open set; the conversation names the ones it knows. */
  readonly code: string;
  /** The upstream the core meant to start from, such as `origin/main`. */
  readonly upstream: string | null;
}

/** Work that was sent and whose workspace the core is still creating, or has just created. */
export interface PendingStart {
  /** Tells this start apart from a later one. */
  readonly id: number;
  readonly instruction: string;
  readonly repositoryName: string;
  /**
   * How many agents the start card chose, so the header keeps their marks' room before the
   * workspace that holds them exists, and the title never shortens when they arrive.
   */
  readonly participantCount: number;
  /** The created workspace, once the core answered. */
  readonly workspaceId: string | null;
  /** What the created workspace started without, when the core said so. */
  readonly baseNotice: BaseNotice | null;
  /**
   * The core's code when the Product Owner the start card proposed could not be hired; the work
   * then starts without it, and its conversation says so.
   */
  readonly hireFailure: string | null;
  /**
   * The failed step's code when the core could not set up the work's coordination; the work then
   * writes without claiming its paths, and its conversation says so (Lervo ADE coordination).
   */
  readonly coordinationFailure: string | null;
  /** The images pasted with the instruction, as its first message shows them. */
  readonly images: readonly ImageMark[];
}

/** A start that failed while another view showed, which the sidebar names until it is opened. */
export interface FailedStart {
  readonly id: string;
  readonly failure: StartFailure;
  /** What the start screen collected for it. */
  readonly draft: StartDraft;
  /** Its project's name, also once the project is gone. */
  readonly repositoryName: string;
  /** Its images while the app still has them; after a restart only `hold` names them. */
  readonly images: readonly PreparedImage[];
  readonly files: readonly AttachedFile[];
  readonly hold: ReturnedHold;
}

/** What keeps a start stored until the start card has recorded all of it as its own. */
type ReturnedHold = Pick<HeldStart, "lent" | "release">;

interface StartStore {
  readonly draft: StartDraft;
  readonly pending: PendingStart | null;
  /** The failure of the last start: the protocol code and, when the core named it, the stage. */
  readonly error: StartFailure | null;
  /** The images of a start that failed, which the start screen puts back with the instruction. */
  readonly returnedImages: readonly PreparedImage[];
  /** The files of a start that failed, which the start screen puts back too. */
  readonly returnedFiles: readonly AttachedFile[];
  /** What keeps a start that failed stored, until the card has recorded it as its own. */
  readonly returnedHold: ReturnedHold | null;
  /** The starts that failed unseen, newest first; null while they are only what is stored. */
  readonly failures: readonly FailedStart[] | null;
}

/**
 * The start screen's state. It outlives the screen, which gives way to the pending workspace as
 * soon as work is sent and returns, with the instruction, if the start fails.
 */
export const useStartStore = create<StartStore>(() => ({
  // No provider until the user chooses one; the start screen offers the core's default.
  draft: { instruction: "", repository: "", provider: "" },
  pending: null,
  error: null,
  returnedImages: [],
  returnedFiles: [],
  returnedHold: null,
  failures: null,
}));

/** Forgets the pending start, when the user turns to something else. */
export function settleStart(): void {
  if (useStartStore.getState().pending !== null) useStartStore.setState({ pending: null });
}

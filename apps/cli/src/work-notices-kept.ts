// The lines that say something was not saved, kept on disk until a session host has them
// (pli_baf3597a). A line lived only in the core's memory until a link took it, so a core that exited
// first, or one whose link had closed, dropped it: a turn's end that was not recorded went unseen.
// A session host keeps what it is told for a conversation that does not run, so once a line is
// written to a live link it is struck here.
import { lstat, readFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { WorkNotice } from "./work-link.js";
import { readFailureLine } from "./work-save-failures.js";

const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Past it the oldest line goes, and the log says how many went. */
export const NOTICES_KEPT = 256;
/** The most values one line holds and the most UTF-16 units one value holds (core-link contract). */
const VALUES = 16;
const VALUE_UNITS = 256;

/**
 * The lines kept: every one that says something was not saved or recorded. `work_mentions` and
 * `work_next` tell of the turn that just ended and say nothing was lost, so they are not kept.
 */
const KEPT = new Set<string>([
  "work_stop_unsaved",
  "work_message_unrecorded",
  "work_message_unsure",
  "work_call_unrecorded",
  "work_turn_unrecorded",
  "owner_words_unsaved",
  "work_inactive",
] satisfies WorkNotice[]);

export const isKeptNotice = (code: string): boolean => KEPT.has(code);

export interface KeptNotice {
  /** The line's own ID, by which it is struck; it never goes to the app. */
  readonly id: string;
  readonly sessionId: string;
  readonly code: WorkNotice;
  readonly parameters: Readonly<Record<string, string>>;
  readonly createdAtMs: number;
}

/** What a core needs of the kept lines. */
export interface NoticeKeeping {
  /** The kept lines, oldest first; none when they cannot be read now. */
  left(): Promise<readonly KeptNotice[]>;
  keep(lines: readonly KeptNotice[]): Promise<void>;
  struck(ids: readonly string[]): Promise<void>;
}

export function keptNoticesPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-notices.json");
}

const isParameters = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length <= VALUES &&
  Object.values(value).every((one) => typeof one === "string" && one.length <= VALUE_UNITS);

const isKept = (value: unknown): value is KeptNotice => {
  const line = value as Partial<KeptNotice> | null;
  return (
    typeof line === "object" &&
    line !== null &&
    typeof line.id === "string" &&
    typeof line.sessionId === "string" &&
    typeof line.code === "string" &&
    KEPT.has(line.code) &&
    isParameters(line.parameters) &&
    Number.isSafeInteger(line.createdAtMs)
  );
};

/** The lines the bytes hold, or null when they are not a file of lines. */
function parsed(bytes: string): unknown[] | null {
  try {
    const notices = (JSON.parse(bytes) as { notices?: unknown } | null)?.notices;
    return Array.isArray(notices) ? notices : null;
  } catch {
    return null;
  }
}

export class KeptNotices implements NoticeKeeping {
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly report: (message: string) => void,
  ) {}

  /**
   * Bytes that are not a file of lines are set aside, never written over. A file that could not be
   * read this time stays where it is, and a later read takes its lines.
   */
  private async read(): Promise<KeptNotice[]> {
    let bytes: string;
    try {
      const status = await lstat(this.path);
      if (!status.isFile() || status.size > MAX_FILE_BYTES)
        throw new Error("The file of kept lines is not one Lervo reads.");
      bytes = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const notices = parsed(bytes);
    if (notices !== null) return notices.filter(isKept);
    await rename(this.path, `${this.path}.unreadable.${Date.now()}`);
    this.report("work_notices_unreadable");
    return [];
  }

  /** One change at a time, in this process and across processes. */
  private change(next: (notices: KeptNotice[]) => KeptNotice[]): Promise<void> {
    const done = this.last.then(() =>
      withPrivateFileLock(this.path, async () =>
        writePrivateJsonFile(this.path, { schemaVersion: 1, notices: next(await this.read()) }),
      ),
    );
    this.last = done.catch(() => undefined);
    return done.catch((error: unknown) =>
      this.report(readFailureLine("work_notices_unwritten", error)),
    );
  }

  left(): Promise<readonly KeptNotice[]> {
    const read = this.last.then(() => this.read());
    this.last = read.catch(() => undefined);
    return read.catch((error: unknown) => {
      this.report(readFailureLine("work_notices_unread", error));
      return [];
    });
  }

  keep(lines: readonly KeptNotice[]): Promise<void> {
    return this.change((notices) => {
      const ids = new Set(notices.map(({ id }) => id));
      const all = [...notices, ...lines.filter(({ id }) => !ids.has(id))];
      const over = all.length - NOTICES_KEPT;
      if (over <= 0) return all;
      this.report(`work_notices_full dropped=${over}`);
      return all.slice(over);
    });
  }

  struck(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve();
    const gone = new Set(ids);
    return this.change((notices) => notices.filter(({ id }) => !gone.has(id)));
  }
}

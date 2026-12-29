// ADR-1076: a turn that does not end is paused once, so that its session starts again on current
// settings. The core offers the pause and the session's pre-tool hook takes it, so both read one
// private file per session beside the launch records, and a core started meanwhile reads it too.
// The hook runs before every tool call: with nothing offered it costs one failed rename.
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";

/** Whether `act` found its file; every failure but an absent one is thrown. */
function found(act: () => void): boolean {
  try {
    act();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Where the pauses offered to a host's running turns are kept. */
function turnPausesDirectory(environment: NodeJS.ProcessEnv): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "turn-pauses");
}

/** The pause of each session, by its digest. Each step is one change of one empty file. */
export class TurnPauseOffers {
  private readonly directory: string;

  constructor(environment: NodeJS.ProcessEnv = process.env) {
    this.directory = turnPausesDirectory(environment);
  }

  private offered(digest: string): string {
    return resolve(this.directory, digest.replace(/[^a-z0-9]/giu, "-"));
  }

  private taken(digest: string): string {
    return `${this.offered(digest)}.taken`;
  }

  /** The session's next tool call may pause its turn. */
  offer(digest: string): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileSync(this.offered(digest), "", { mode: 0o600 });
  }

  /** No tool call may take it any more. One that took it already pauses the turn all the same. */
  withdraw(digest: string): void {
    rmSync(this.offered(digest), { force: true });
  }

  /** The hook takes the pause, which only one hook can. */
  take(digest: string): boolean {
    return found(() => renameSync(this.offered(digest), this.taken(digest)));
  }

  /** A turn of the session ended: whether a hook had taken the pause in it. Answered once. */
  endedPaused(digest: string): boolean {
    return found(() => unlinkSync(this.taken(digest)));
  }
}

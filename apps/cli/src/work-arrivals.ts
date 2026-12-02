// The owner's messages that have no record yet (ADR-0700). One is noted on disk the moment it comes
// and struck when its record is written, so a core that stops in between, as during the move of old
// records, records it at its next start: none is lost, and the ID its record takes says which it is.
// The words stay in the session's transcript; only who they were for is kept.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

const MAX_FILE_BYTES = 1024 * 1024;
/** Far more than one move or one start lets wait; the oldest go past it. */
const ARRIVALS_KEPT = 256;

export interface WorkArrival {
  readonly itemId: string;
  readonly sessionId: string;
  readonly busy: boolean;
}

export function workArrivalsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-arrivals.json");
}

const isArrival = (value: unknown): value is WorkArrival => {
  const arrival = value as Partial<WorkArrival> | null;
  return (
    typeof arrival === "object" &&
    arrival !== null &&
    typeof arrival.itemId === "string" &&
    typeof arrival.sessionId === "string" &&
    typeof arrival.busy === "boolean"
  );
};

export class WorkArrivals {
  /** What a core before this one left, oldest first. */
  readonly left: Promise<readonly WorkArrival[]>;
  private last: Promise<unknown>;

  constructor(
    private readonly path: string,
    private readonly newItemId: () => string,
    private readonly report: (message: string) => void,
  ) {
    this.left = this.read().catch(() => {
      report("work_arrivals_unreadable");
      return [];
    });
    this.last = this.left;
  }

  private async read(): Promise<WorkArrival[]> {
    const file = await readPrivateJsonFile(this.path, MAX_FILE_BYTES);
    if (file.status === "absent") return [];
    const arrivals =
      file.status === "read" ? (file.value as { arrivals?: unknown } | null)?.arrivals : null;
    if (!Array.isArray(arrivals)) throw new Error("The owner's kept messages could not be read.");
    return arrivals.filter(isArrival);
  }

  private change(next: (arrivals: WorkArrival[]) => WorkArrival[]): Promise<void> {
    const done = this.last.then(() =>
      withPrivateFileLock(this.path, async () =>
        writePrivateJsonFile(this.path, { schemaVersion: 1, arrivals: next(await this.read()) }),
      ),
    );
    this.last = done.catch(() => undefined);
    return done.catch(() => this.report("work_arrivals_unwritten"));
  }

  /** Notes a message that came, and answers the ID its record takes. */
  async keep(sessionId: string, busy: boolean): Promise<string> {
    const itemId = this.newItemId();
    await this.change((arrivals) =>
      [...arrivals, { itemId, sessionId, busy }].slice(-ARRIVALS_KEPT),
    );
    return itemId;
  }

  /** Its record is written. */
  recorded(itemId: string): Promise<void> {
    return this.change((arrivals) => arrivals.filter((arrival) => arrival.itemId !== itemId));
  }
}

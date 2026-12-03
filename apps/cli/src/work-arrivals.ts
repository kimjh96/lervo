// The owner's messages that are not known to be with their agent yet (ADR-0700). One is kept on disk
// the moment it comes, with its ID and when it was written, and struck when its record is written and
// a turn of its session ended after it. A core that stops in between looks at each at its next start:
// none is lost, none is recorded twice, and nobody is called for words no agent got.
import { lstat, readdir, readFile, rename } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** Past it a message is not kept: it goes to its agent and is recorded as it would be without. */
export const ARRIVALS_KEPT = 256;

export interface WorkArrival {
  readonly itemId: string;
  readonly sessionId: string;
  /** A turn of the session was running. */
  readonly busy: boolean;
  /** Only for finding it in a transcript. */
  readonly saidAt: string;
  /** When the owner pressed Send, as the app says: a wait before it came here can be told. */
  readonly pressedAt?: string;
  /** The owner's words, kept only until they are known to be with the agent. */
  readonly text: string;
  /** Nobody knows whether the agent got it; the owner is shown it until they write there again. */
  readonly unsure?: true;
  /** What the owner did there after it: a later message stands for it, a stop holds. */
  readonly later?: "message" | "stop";
}

export function workArrivalsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-arrivals.json");
}

const UNREADABLE = ".unreadable.";

/** Whether a file of kept messages that could not be read was set aside, and is still there. */
export async function unreadableArrivals(path: string): Promise<boolean> {
  const names = await readdir(dirname(path)).catch(() => []);
  return names.some((name) => name.startsWith(`${basename(path)}${UNREADABLE}`));
}

/** The messages the bytes hold, or null when they are not a file of messages. */
function parsed(bytes: string): unknown[] | null {
  try {
    const arrivals = (JSON.parse(bytes) as { arrivals?: unknown } | null)?.arrivals;
    return Array.isArray(arrivals) ? arrivals : null;
  } catch {
    return null;
  }
}

const isArrival = (value: unknown): value is WorkArrival => {
  const arrival = value as Partial<WorkArrival> | null;
  return (
    typeof arrival === "object" &&
    arrival !== null &&
    typeof arrival.itemId === "string" &&
    typeof arrival.sessionId === "string" &&
    typeof arrival.busy === "boolean" &&
    typeof arrival.saidAt === "string" &&
    typeof arrival.text === "string"
  );
};

export class WorkArrivals {
  /** What a core before this one left, oldest first. */
  readonly left: Promise<readonly WorkArrival[]>;
  /** What a core before this one left could not be read, so what came before now is not known. */
  leftUnread = false;
  private last: Promise<unknown>;

  constructor(
    private readonly path: string,
    private readonly newItemId: () => string,
    private readonly report: (message: string) => void,
  ) {
    // What could not be read now is read by the next start; it stays on disk meanwhile.
    this.left = this.read().catch(() => {
      this.leftUnread = true;
      report("work_arrivals_unread");
      return [];
    });
    this.last = this.left;
  }

  /**
   * The kept messages. Only bytes that are not a file of messages are set aside, never written over,
   * and a new file keeps what comes from now on. A file that could not be read this time, as when
   * its permissions were wrong for a moment, stays where it is: this read fails, and a later one
   * reads its messages.
   */
  private async read(): Promise<WorkArrival[]> {
    let bytes: string;
    try {
      const status = await lstat(this.path);
      if (!status.isFile() || status.size > MAX_FILE_BYTES)
        throw new Error("The file of the owner's kept messages is not one Lervo reads.");
      bytes = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const arrivals = parsed(bytes);
    if (arrivals !== null) return arrivals.filter(isArrival);
    await rename(this.path, `${this.path}${UNREADABLE}${Date.now()}`);
    this.report("work_arrivals_unreadable");
    return [];
  }

  private change(next: (arrivals: WorkArrival[]) => WorkArrival[]): Promise<void> {
    return this.write(next).catch(() => this.report("work_arrivals_unwritten"));
  }

  private write(next: (arrivals: WorkArrival[]) => WorkArrival[]): Promise<void> {
    const done = this.last.then(() =>
      withPrivateFileLock(this.path, async () =>
        writePrivateJsonFile(this.path, { schemaVersion: 1, arrivals: next(await this.read()) }),
      ),
    );
    this.last = done.catch(() => undefined);
    return done;
  }

  /** Keeps a message that came, and answers the ID its record takes. */
  async keep({
    itemId = this.newItemId(),
    ...message
  }: Omit<WorkArrival, "itemId" | "unsure" | "later"> & { itemId?: string }): Promise<string> {
    await this.change((arrivals) => {
      // The owner wrote there again, so what they were shown before is answered. The same message
      // given once more is one.
      const others = arrivals.filter(
        (arrival) =>
          arrival.itemId !== itemId &&
          (arrival.unsure !== true || arrival.sessionId !== message.sessionId),
      );
      if (others.length < ARRIVALS_KEPT) return [...others, { itemId, ...message }];
      this.report("work_arrivals_full");
      return others;
    });
    return itemId;
  }

  /** The words of a kept message; null when there is none. */
  async textOf(itemId: string): Promise<string | null> {
    await this.last;
    return (await this.read()).find((arrival) => arrival.itemId === itemId)?.text ?? null;
  }

  /** It is recorded and with its agent. */
  settled(itemIds: readonly string[]): Promise<void> {
    return this.change((arrivals) => arrivals.filter(({ itemId }) => !itemIds.includes(itemId)));
  }

  /** Notes what the owner did after these; it fails when that cannot be kept. */
  later(itemIds: ReadonlySet<string>, what: NonNullable<WorkArrival["later"]>): Promise<void> {
    return this.write((arrivals) =>
      arrivals.map((arrival) =>
        !itemIds.has(arrival.itemId) || arrival.later === "message"
          ? arrival
          : { ...arrival, later: what },
      ),
    );
  }

  /** Nobody knows whether its agent got it. */
  unsure(itemId: string): Promise<void> {
    return this.change((arrivals) =>
      arrivals.map((arrival) =>
        arrival.itemId === itemId ? { ...arrival, unsure: true } : arrival,
      ),
    );
  }
}

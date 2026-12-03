// The turns the records hold as given out that no session runs any more (ADR-0700).
import {
  endWorkTurn,
  type WorkCall,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { WatchedSessions } from "./core-link-turn-push.js";
import type { WorkRoomPorts } from "./work-room-deliveries.js";

type Ports = Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable" | "move" | "sessionDigest">;

/** A call no session took, for the owner's list. */
export async function callMissed(
  ports: Pick<WorkRoomPorts, "move">,
  root: string,
  { itemId, revision }: Pick<WorkCall, "itemId" | "revision">,
  code: string,
): Promise<void> {
  await ports.move(root, () => ({
    ok: true,
    itemId,
    events: [{ type: "plan.work.undelivered", payload: { itemId, revision, code } }],
  }));
}

/**
 * The app came back: a turn given out before that no session runs was cut off and follows rule 2.
 * One of which the app cannot tell is not started again, and the owner's list shows it.
 *
 * A repository whose records cannot be read or written then stays owed, and no call of it goes out
 * before its turns are settled: a call given out meanwhile would be taken for a cut-off one. What is
 * owed is tried again before the calls that may go out are next looked at, as when the records
 * change.
 */
export class CutOffTurns {
  /** The sessions the app named, and the repositories still owed; null roots are all of them. */
  private owed: {
    readonly sessions: WatchedSessions;
    roots: ReadonlySet<string> | null;
    tried: boolean;
  } | null = null;

  constructor(private readonly ports: Ports & Pick<WorkRoomPorts, "runs">) {}

  /** The app says which sessions run: every repository is owed again. */
  owe(sessions: WatchedSessions): void {
    this.owed = { sessions, roots: null, tried: false };
  }

  /** Settles what is owed; answers the repositories whose calls must wait for it. */
  async settle(): Promise<ReadonlySet<string>> {
    const { owed, ports } = this;
    if (owed === null) return NONE;
    // A session the app named that has ended since was cut off, as far as the records know.
    const sessions = owed.tried
      ? { ...owed.sessions, running: owed.sessions.running.filter((id) => ports.runs(id)) }
      : owed.sessions;
    owed.tried = true;
    const left = new Set<string>();
    for (const root of await ports.roots()) {
      if (owed.roots !== null && !owed.roots.has(root)) continue;
      try {
        const ledger = await ports.ledger(root);
        for (const record of ledger.records.values())
          await cutOffTurn(ports, root, ledger, record, sessions);
      } catch (error) {
        ports.unreadable(root, error);
        left.add(root);
      }
    }
    owed.roots = left;
    if (left.size === 0) this.owed = null;
    return left;
  }
}

const NONE: ReadonlySet<string> = new Set();

async function cutOffTurn(
  ports: Ports,
  root: string,
  ledger: WorkLedger,
  record: WorkRecord,
  sessions: WatchedSessions,
): Promise<void> {
  const party = record.with;
  if (record.state !== "open" || party.kind !== "agent") return;
  const called = ledger.called.get(record.itemId) ?? 0;
  if (called === 0 || called < record.callRevision) return;
  // A result nobody was called for yet has no turn that could have been cut off.
  if (record.result !== null && called < record.revision) return;
  const among = async (ids: readonly string[]) => {
    const digests = await Promise.all(ids.map((id) => ports.sessionDigest(id)));
    return digests.some((digest) => ledger.sessions.get(digest ?? "")?.itemId === record.itemId);
  };
  if (await among(sessions.running)) return;
  if (await among(sessions.unknown)) {
    await callMissed(ports, root, record, "unknown");
    return;
  }
  await ports.move(root, (latest) =>
    endWorkTurn(latest, {
      agent: party,
      itemId: record.itemId,
      shown: [],
      ending: { kind: "cut_off" },
      changedFiles: false,
    }),
  );
}

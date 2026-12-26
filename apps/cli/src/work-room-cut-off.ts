// The turns the records hold as given out that no session runs any more (ADR-0700).
import {
  openRecords,
  endWorkTurn,
  type WorkAgent,
  type WorkCall,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { WatchedSessions } from "./core-link-turn-push.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

type Ports = Pick<WorkRoomPorts, "ledger" | "unreadable" | "move" | "sessionDigest">;

/**
 * A call no session took, for the owner's list. When the core refused to start the session of the
 * party it was for, the stage that failed and its cause go with it.
 */
export async function callMissed(
  ports: Pick<WorkRoomPorts, "move"> & Partial<Pick<WorkRoomPorts, "joinFailure">>,
  root: string,
  { itemId, revision }: Pick<WorkCall, "itemId" | "revision">,
  code: string,
  party?: WorkRecord["with"],
): Promise<void> {
  const agent = party?.kind === "agent" ? (party as WorkAgent) : null;
  const failure =
    agent === null ? null : ports.joinFailure?.(agent.workspaceId, agent.agentId, code);
  const why = {
    ...(failure?.stage == null ? {} : { stage: failure.stage }),
    ...(failure?.cause == null ? {} : { cause: failure.cause }),
  };
  await ports.move(root, () => ({
    ok: true,
    itemId,
    events: [{ type: "plan.work.undelivered", payload: { itemId, revision, code, ...why } }],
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
  /**
   * The sessions the app named, the repositories still owed, null until a look lists them, those of
   * them tried before, and the sessions a turn began in since.
   */
  private owed: {
    readonly sessions: WatchedSessions;
    roots: Set<string> | null;
    readonly tried: Set<string>;
    readonly began: Set<string>;
  } | null = null;

  constructor(private readonly ports: Ports & Pick<WorkRoomPorts, "runs">) {}

  /** The app says which sessions run: every repository is owed again. */
  owe(sessions: WatchedSessions): void {
    this.owed = { sessions, roots: null, tried: new Set(), began: new Set() };
  }

  /**
   * A turn of the session starts here. A look settles each repository in a part of its own, so a
   * turn may start after the app named its sessions and before its repository is settled: it runs,
   * and was not cut off.
   */
  began(sessionId: string): void {
    this.owed?.began.add(sessionId);
  }

  /** The repositories there are now: of those, the ones owed, all of them the first time. */
  among(roots: readonly string[]): void {
    const { owed } = this;
    if (owed === null) return;
    owed.roots = new Set(roots.filter((root) => owed.roots?.has(root) ?? true));
    if (owed.roots.size === 0) this.owed = null;
  }

  /** Whether the repository still has turns to settle ({@link settle}). */
  owes(root: string): boolean {
    return this.owed !== null && (this.owed.roots?.has(root) ?? true);
  }

  /** Settles what a repository is owed; false when it stays owed and its calls must wait for it. */
  async settle(root: string): Promise<boolean> {
    const { owed, ports } = this;
    if (owed === null) return true;
    // An app that came back during a look owes every repository again: the next look, which lists
    // them, settles them, and until then none gives out a call.
    if (owed.roots === null) return false;
    if (!owed.roots.has(root)) return true;
    // A session the app named that has ended since was cut off, as far as the records know.
    const named = [...owed.sessions.running, ...owed.began];
    const sessions = {
      ...owed.sessions,
      running: owed.tried.has(root) ? named.filter((id) => ports.runs(id)) : named,
    };
    owed.tried.add(root);
    try {
      const ledger = await ports.ledger(root);
      const given = openRecords(ledger).filter((record) => givenOut(ledger, record));
      if (given.length > 0) {
        // Read once for the repository: each session's digest reads the host's launch records, and
        // once for each record held every turn end behind this part (pli_8dca1c5b).
        const running = await workOfSessions(ports, ledger, sessions.running);
        const unknown = await workOfSessions(ports, ledger, sessions.unknown);
        for (const record of given)
          if (!running.has(record.itemId))
            await cutOffTurn(ports, root, record, unknown.has(record.itemId));
      }
    } catch (error) {
      ports.unreadable(root, error);
      return false;
    }
    owed.roots.delete(root);
    if (owed.roots.size === 0) this.owed = null;
    return true;
  }
}

/** A record held as given out to an agent, whose turn may have been cut off. */
function givenOut(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.state !== "open" || record.with.kind !== "agent") return false;
  const called = ledger.called.get(record.itemId) ?? 0;
  if (called === 0 || called < record.callRevision) return false;
  // A result nobody was called for yet has no turn that could have been cut off.
  return record.result === null || called >= record.revision;
}

/** The records whose last call went to one of these sessions. */
async function workOfSessions(
  ports: Pick<Ports, "sessionDigest">,
  ledger: WorkLedger,
  sessionIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const digests = await Promise.all(sessionIds.map((id) => ports.sessionDigest(id)));
  return new Set(
    digests.flatMap((digest) => {
      const call = digest === null ? undefined : ledger.sessions.get(digest);
      return call === undefined ? [] : [call.itemId];
    }),
  );
}

/** Ends the turn of a record no running session has, or lists it when the app cannot tell. */
async function cutOffTurn(
  ports: Ports,
  root: string,
  record: WorkRecord,
  unknown: boolean,
): Promise<void> {
  const party = record.with;
  if (party.kind !== "agent") return;
  if (unknown) {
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

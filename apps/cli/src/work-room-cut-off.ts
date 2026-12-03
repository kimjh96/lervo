// The turns the records hold as given out that no session runs any more (ADR-0700).
import {
  endWorkTurn,
  type WorkCall,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { WatchedSessions } from "./core-link-turn-push.js";
import { readable, type WorkRoomPorts } from "./work-room-deliveries.js";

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
 */
export async function cutOffTurns(ports: Ports, sessions: WatchedSessions): Promise<void> {
  for await (const [root, ledger] of readable(ports))
    for (const record of ledger.records.values())
      await cutOffTurn(ports, root, ledger, record, sessions);
}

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

// How the session host says calls went (`turns.report`, ADR-0700), read together: the records are
// read once for every report that arrived together, and a call they already record as given is
// answered without a write. A new core hears every report the app kept, up to 1024; one read and
// one write each held a turn's end behind 253 of them for 25s, and the reports the app's 30s wait
// gave up on stayed to be told again at the next start (pli_c9284e4b).
import type { TurnReport } from "./core-link-turn-push.js";
import { callMissed } from "./work-room-cut-off.js";
import type { WorkDeliveries } from "./work-room-deliveries.js";
import { callOf } from "./work-room-deliveries.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { readable } from "./work-room-records.js";

/** Of each report, in order: whether a record has its call, or why it could not be saved. */
export type ReportsKnown = readonly PromiseSettledResult<boolean>[];

/**
 * Records each report against the first repository whose records have its call, in the order they
 * came. A report whose save fails fails alone; one of no call, or of a call no record has, is not
 * known. `began` hears of the session of each call recorded here for the first time.
 */
export async function reportCalls(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable" | "move" | "sessionDigest"> &
    Partial<Pick<WorkRoomPorts, "joinFailure">>,
  deliveries: Pick<WorkDeliveries, "recorded">,
  began: (sessionId: string) => void,
  reports: readonly TurnReport[],
): Promise<ReportsKnown> {
  const known: PromiseSettledResult<boolean>[] = reports.map(() => ({
    status: "fulfilled",
    value: false,
  }));
  const open = new Set(
    reports.flatMap((report, at) => (callOf(report.deliveryId) === null ? [] : [at])),
  );
  if (open.size === 0) return known;
  for await (const [root, ledger] of readable(ports)) {
    for (const at of open) {
      const report = reports[at]!;
      const call = callOf(report.deliveryId)!;
      const record = ledger.records.get(call.itemId);
      if (record === undefined || call.revision > record.revision) continue;
      open.delete(at);
      // Read before this report's turn among the others; the write reads them again under its lock.
      const given = (ledger.called.get(call.itemId) ?? 0) >= call.revision;
      try {
        if (report.outcome === "written") {
          if (!given) {
            began(report.sessionId!);
            await deliveries.recorded(root, call, await ports.sessionDigest(report.sessionId!));
          }
        } else {
          const code = report.outcome === "unknown" ? "unknown" : report.code!;
          await callMissed(ports, root, call, code, record.with);
        }
        known[at] = { status: "fulfilled", value: true };
      } catch (reason) {
        known[at] = { status: "rejected", reason };
      }
    }
    if (open.size === 0) break;
  }
  return known;
}

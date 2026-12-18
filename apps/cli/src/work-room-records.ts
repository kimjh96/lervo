// Reading the work records of every repository this host serves, for the room's turns: what their
// results landed, who sent a delivered turn, whose session worked last, and when they move next.
import {
  nextWaitEnd,
  type WorkLanded,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { deliveredTextDigest } from "./room-envelope.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { approvedCommitsOf } from "./work-landed.js";

/** The commits the results among these records name. */
export const resultCommits = (records: readonly WorkRecord[]): (string | null)[] =>
  records.map(({ result }) => result?.commit ?? null);

/** What the merge commits of these records' results landed, as the repository's Git says. */
export async function landedOf(
  ports: Pick<WorkRoomPorts, "ledger" | "landed">,
  root: string,
  itemIds: readonly string[],
): Promise<WorkLanded> {
  if (itemIds.length === 0) return new Map();
  const ledger = await ports.ledger(root);
  const commits = resultCommits(itemIds.flatMap((itemId) => ledger.records.get(itemId) ?? []));
  return (await ports.landed(root, commits, approvedCommitsOf(ledger, itemIds))).landed;
}

/**
 * For each delivered turn read back from a transcript, the agent whose words it carried, as the
 * record of its call names it; null where no record does, or for no text (pli_79b5ffe8).
 */
export async function recordedSenders(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable">,
  texts: readonly (string | null)[],
): Promise<(string | null)[]> {
  const found: (string | null)[] = texts.map(() => null);
  const digests = texts.map((text) => (text === null ? null : deliveredTextDigest(text)));
  if (digests.every((digest) => digest === null)) return found;
  for await (const [, ledger] of readable(ports))
    digests.forEach((digest, at) => {
      if (digest !== null) found[at] ??= ledger.deliveredFrom.get(digest) ?? null;
    });
  return found;
}

/** Each repository's records. One that cannot be read is reported and stops no other. */
export async function* readable(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable">,
  skipped: ReadonlySet<string> = new Set(),
): AsyncGenerator<readonly [root: string, ledger: WorkLedger]> {
  for (const root of await ports.roots()) {
    if (skipped.has(root)) continue;
    let ledger: WorkLedger;
    try {
      ledger = await ports.ledger(root);
    } catch (error) {
      ports.unreadable(root, error);
      continue;
    }
    yield [root, ledger];
  }
}

/** Of `sessions`, the one whose turn the records hold last. */
export async function lastWorked(
  ports: Pick<WorkRoomPorts, "sessionDigest">,
  ledger: WorkLedger,
  sessions: readonly string[],
): Promise<string | null> {
  const order = [...ledger.sessions.keys()];
  let last: { readonly sessionId: string; readonly at: number } | null = null;
  for (const sessionId of sessions) {
    const at = order.indexOf((await ports.sessionDigest(sessionId)) ?? "");
    if (at >= 0 && at > (last?.at ?? -1)) last = { sessionId, at };
  }
  return last?.sessionId ?? null;
}

/**
 * The next time records move by themselves: the earliest reset time of a usage limit that holds an
 * agent and is still to come, or the deadline of a wait on a pull request's checks.
 */
export async function nextRecordTime(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable" | "now">,
): Promise<string | null> {
  const times: string[] = [];
  for await (const [, ledger] of readable(ports)) {
    for (const { reason, until } of ledger.holds.values())
      if (reason === "limited" && until !== null && until > ports.now()) times.push(until);
    // One that passed was run out by the last look; a write that failed waits for the next.
    const wait = nextWaitEnd(ledger);
    if (wait !== null && wait > ports.now()) times.push(wait);
  }
  return times.toSorted()[0] ?? null;
}

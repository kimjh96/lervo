// Reading the work records of every repository this host serves, for the room's turns: what their
// results landed, who sent a delivered turn, whose session worked last, and when they move next.
import {
  nextWaitEnd,
  NOTHING_LANDED,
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
  if (itemIds.length === 0) return NOTHING_LANDED;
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
): AsyncGenerator<readonly [root: string, ledger: WorkLedger]> {
  for (const root of await ports.roots()) {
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
 * The next time a repository's records move by themselves: the earliest reset time of a usage limit
 * that holds an agent, or the deadline of a wait that holds, later than `since`, when this look
 * began on the repository. A time that passed after that is still answered, so the next look comes
 * at once: this one may have settled the waits before it passed. A time that passed by `since` was
 * this look's to settle; a write that failed waits for the next look, and arms no timer that would
 * only fail again.
 */
export function nextRecordTimeOf(ledger: WorkLedger, since: string): string | null {
  const times = [...ledger.holds.values()].flatMap(({ reason, until }) =>
    reason === "limited" && until !== null && until > since ? [until] : [],
  );
  const wait = nextWaitEnd(ledger, since);
  if (wait !== null) times.push(wait);
  return times.toSorted()[0] ?? null;
}

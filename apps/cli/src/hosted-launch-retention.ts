// Which hosted launch records the host keeps within its bound (Lervo ADE sessions, "Launch
// descriptor record"). Before 2026-11-29 the newest 256 were kept whatever they were, and a busy
// host dropped the only record of a member still working in an open conversation: the core then
// took the agent for a newcomer at its next mention, in a new worktree.

/** What retention reads of a record. */
export interface RetainedRecord {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly agentId?: string;
  readonly access?: "read";
  readonly room?: string;
  readonly retiredAt?: string;
}

/** One session's records: each launch of the same session in the same place. */
function sessionKey(record: RetainedRecord): string {
  return JSON.stringify([
    record.workspaceId,
    record.sessionId,
    record.agentId ?? null,
    record.access ?? null,
    record.room ?? null,
  ]);
}

/** The conversation a record takes part in: a member's `room`, or its own workspace (ADR-0661). */
function conversationOf(record: RetainedRecord): string {
  return record.room ?? record.workspaceId;
}

/** One agent's place in a conversation: the conversation, and the workspace it works in there. */
function placeKey(record: RetainedRecord): string {
  return JSON.stringify([conversationOf(record), record.workspaceId, record.agentId ?? null]);
}

/** The index of the last record of each key, in record order. */
function lastOf(records: readonly RetainedRecord[], key: (record: RetainedRecord) => string) {
  const last = new Map<string, number>();
  records.forEach((record, index) => last.set(key(record), index));
  return new Set(last.values());
}

/** Drops the oldest records not in `keep` until at most `limit` remain, in record order. */
function dropOldest<T>(records: readonly T[], limit: number, keep: (index: number) => boolean) {
  let excess = records.length - limit;
  return records.filter((_record, index) => {
    if (excess <= 0 || keep(index)) return true;
    excess -= 1;
    return false;
  });
}

/**
 * Drops whole conversations until at most `limit` records remain, the one whose newest record is
 * oldest first, so a conversation still at work keeps its agents over one long idle.
 */
function dropIdlestConversations<T extends RetainedRecord>(records: readonly T[], limit: number) {
  const active = new Map<string, number>();
  records.forEach((record, index) => active.set(conversationOf(record), index));
  const activity = (index: number) => active.get(conversationOf(records[index]!)) ?? index;
  const order = records.map((_record, index) => index);
  order.sort((left, right) => activity(left) - activity(right) || left - right);
  const dropped = new Set(order.slice(0, Math.max(0, records.length - limit)));
  return records.filter((_record, index) => !dropped.has(index));
}

/**
 * The records to keep, at most `limit`, in their order:
 * 1. Only the last record of each session: every reader finds a session's newest record, and the
 *    last one carries what the earlier ones held (`listedAt`, the lead's `participants`).
 * 2. Past the bound, the oldest records leave first, except the last record of each agent's place
 *    in a conversation not retired. A member's older session in the same workspace leaves; its
 *    session in another workspace of the conversation stays, so retiring the conversation still
 *    finds that worktree.
 * 3. Past the bound still, the idlest conversations leave whole, so the file never grows past it.
 */
export function retainedRecords<T extends RetainedRecord>(
  records: readonly T[],
  limit: number,
): T[] {
  const sessions = lastOf(records, sessionKey);
  const latest = records.filter((_record, index) => sessions.has(index));
  if (latest.length <= limit) return latest;
  const places = lastOf(latest, placeKey);
  const open = dropOldest(
    latest,
    limit,
    (index) => places.has(index) && latest[index]?.retiredAt === undefined,
  );
  return dropIdlestConversations(open, limit);
}

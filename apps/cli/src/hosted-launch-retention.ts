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
  readonly swept?: { readonly state: "retiring" | "retired"; readonly at: string };
}

/**
 * How long a workspace the sweep removed keeps its place past the bound: as long as the cleanup
 * record, so a join finds its restore data on the record itself for those 30 days (ADR-0695).
 */
export const SWEPT_RETIRED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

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
 * Whether the record may leave first: the owner retired its workspace, or the sweep removed it
 * more than 30 days ago. A sweep removal within 30 days keeps its place like an open one.
 */
function retired(record: RetainedRecord | undefined, now: number): boolean {
  const swept = record?.swept;
  return (
    record?.retiredAt !== undefined ||
    (swept?.state === "retired" && now - Date.parse(swept.at) >= SWEPT_RETIRED_KEEP_MS)
  );
}

/** Whether a record is its conversation's lead: its own workspace's writer, neither member nor reader. */
function leads(record: RetainedRecord): boolean {
  return record.room === undefined && record.access === undefined;
}

/**
 * Splits off what must leave of open conversations' records so at most `limit` remain: members'
 * records before any lead's, so a conversation stays listed to the last, and within each, the
 * conversation whose newest record is oldest first, so one still at work keeps its agents over one
 * long idle.
 */
function dropIdlestConversations<T extends RetainedRecord>(records: readonly T[], limit: number) {
  const active = new Map<string, number>();
  records.forEach((record, index) => active.set(conversationOf(record), index));
  const rank = (index: number) => {
    const record = records[index]!;
    return [Number(leads(record)), active.get(conversationOf(record)) ?? index, index];
  };
  const order = records.map((_record, index) => index);
  order.sort((left, right) => {
    const [a, b] = [rank(left), rank(right)];
    return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  });
  const dropped = new Set(order.slice(0, Math.max(0, records.length - limit)));
  return {
    kept: records.filter((_record, index) => !dropped.has(index)),
    evicted: records.filter((_record, index) => dropped.has(index)),
  };
}

/** What a rewrite keeps, and the open conversations' records it still had to drop. */
export interface Retention<T> {
  readonly kept: T[];
  /** Records of conversations not retired that left only because the bound was full. */
  readonly evicted: T[];
}

/**
 * The records to keep, at most `limit`, in their order:
 * 1. Only the last record of each session: every reader finds a session's newest record, and the
 *    last one carries what the earlier ones held (`listedAt`, the lead's `participants`).
 * 2. Past the bound, the oldest records leave first, except the last record of each agent's place
 *    in a conversation not retired. A member's older session in the same workspace leaves; its
 *    session in another workspace of the conversation stays, so retiring the conversation still
 *    finds that worktree. Readers pick each agent's newest record, never that older one.
 * 3. Past the bound still, open conversations' records leave too (`dropIdlestConversations`), and
 *    the caller notes them, so the file never grows past the bound and the loss is never silent.
 */
export function retainRecords<T extends RetainedRecord>(
  records: readonly T[],
  limit: number,
  now: number = Date.now(),
): Retention<T> {
  const sessions = lastOf(records, sessionKey);
  const latest = records.filter((_record, index) => sessions.has(index));
  if (latest.length <= limit) return { kept: latest, evicted: [] };
  const places = lastOf(latest, placeKey);
  const open = dropOldest(
    latest,
    limit,
    (index) => places.has(index) && !retired(latest[index], now),
  );
  return dropIdlestConversations(open, limit);
}

// The provider transcript of a workspace's hosted session, in pages, for the session host that
// rebuilds the native conversation's index from it (core-link protocol, `transcript.read`).
import { hasTranscriptReader, type HostedTranscriptItem } from "@lervo/adapter-contract";

import { locateWorkspaceSession } from "./workspace-launch-service.js";

/** Bytes of item text and tool detail in one page at most, far below a core-link line's bound. */
export const MAX_PAGE_TEXT_BYTES = 4 * 1024 * 1024;
/** Readers kept between pages; a session host reads one transcript at a time. */
const MAX_CURSORS = 4;

interface Cursor {
  readonly workspaceId: string;
  /** The session read, when not the workspace's own. */
  readonly sessionId: string | undefined;
  readonly items: AsyncIterator<HostedTranscriptItem>;
  /** An item read past the previous page's bound. */
  held: HostedTranscriptItem | undefined;
  offset: number;
}

export interface TranscriptPage {
  items: HostedTranscriptItem[];
  complete: boolean;
}

/** The bytes an item holds in a page: its text, or its tool detail and shell output. */
function textBytes(item: HostedTranscriptItem): number {
  const content = item.content;
  if ("text" in content) return Buffer.byteLength(content.text);
  if (content.kind !== "tool_activity") return 0;
  return (
    (content.detail === undefined ? 0 : Buffer.byteLength(JSON.stringify(content.detail))) +
    (content.output === undefined ? 0 : Buffer.byteLength(content.output))
  );
}

/**
 * The session host's `turn_ended` mark, which it records live where the agent stopped: the
 * transcript places it after the item its turn ended with, so a rebuilt conversation keeps where
 * each turn ended and a reply sent mid-turn stays inside its turn (pli_f6518b82).
 */
async function* withTurnEnds(
  items: AsyncIterator<HostedTranscriptItem>,
): AsyncGenerator<HostedTranscriptItem, void, undefined> {
  for (let next = await items.next(); next.done !== true; next = await items.next()) {
    const { content, createdAtMs, endsTurn } = next.value;
    yield next.value;
    if (endsTurn === true && content.kind !== "lervo_notice")
      yield { content: { kind: "lervo_notice", code: "turn_ended", parameters: {} }, createdAtMs };
  }
}

/**
 * Reads transcript pages in order. A request that continues the previous page resumes its reader,
 * so reading a transcript page by page reads its file once.
 */
export class WorkspaceTranscripts {
  private readonly cursors: Cursor[] = [];

  constructor(
    private readonly open: (
      workspaceId: string,
      sessionId: string | undefined,
    ) => Promise<AsyncIterator<HostedTranscriptItem> | null> = openTranscript,
  ) {}

  /**
   * A page of the transcript of the workspace's session, or of `sessionId`, a session it ran
   * before: the session host names the one a launch continues (ADR-0821).
   */
  async read(
    workspaceId: string,
    offset: number,
    limit: number,
    sessionId?: string,
  ): Promise<TranscriptPage> {
    const cursor = await this.cursor(workspaceId, sessionId, offset);
    if (cursor === null) return { items: [], complete: true };
    const items: HostedTranscriptItem[] = [];
    let bytes = 0;
    for (;;) {
      const next = cursor.held ?? (await cursor.items.next()).value;
      cursor.held = undefined;
      if (next === undefined) {
        this.forget(cursor);
        return { items, complete: true };
      }
      const size = textBytes(next);
      if (items.length >= limit || (items.length > 0 && bytes + size > MAX_PAGE_TEXT_BYTES)) {
        cursor.held = next;
        cursor.offset += items.length;
        return { items, complete: false };
      }
      items.push(next);
      bytes += size;
    }
  }

  private async cursor(
    workspaceId: string,
    sessionId: string | undefined,
    offset: number,
  ): Promise<Cursor | null> {
    const kept = this.cursors.find(
      (cursor) =>
        cursor.workspaceId === workspaceId &&
        cursor.sessionId === sessionId &&
        cursor.offset === offset,
    );
    if (kept !== undefined) return kept;
    const read = await this.open(workspaceId, sessionId);
    if (read === null) return null;
    const items = withTurnEnds(read);
    const cursor: Cursor = { workspaceId, sessionId, items, held: undefined, offset: 0 };
    for (let skipped = 0; skipped < offset; skipped += 1)
      if ((await items.next()).done === true) return { ...cursor, offset };
    cursor.offset = offset;
    this.cursors.push(cursor);
    while (this.cursors.length > MAX_CURSORS) this.forget(this.cursors[0] as Cursor);
    return cursor;
  }

  private forget(cursor: Cursor): void {
    const index = this.cursors.indexOf(cursor);
    if (index !== -1) this.cursors.splice(index, 1);
    void cursor.items.return?.();
  }
}

/**
 * The transcript reader of the workspace's session, or of `sessionId` in the same working
 * directory, or `null` when its provider keeps none.
 */
async function openTranscript(
  workspaceId: string,
  sessionId: string | undefined,
): Promise<AsyncIterator<HostedTranscriptItem> | null> {
  const { previous, workingDirectory, adapter } = await locateWorkspaceSession(workspaceId);
  if (!hasTranscriptReader(adapter)) return null;
  return adapter
    .readTranscript({ sessionId: sessionId ?? previous.sessionId, workingDirectory })
    [Symbol.asyncIterator]();
}

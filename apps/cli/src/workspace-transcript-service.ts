// The provider transcript of a workspace's hosted session, in pages, for the session host that
// rebuilds the native conversation's index from it (core-link protocol, `transcript.read`). A read
// may start after a mark an earlier read's last page gave, so a host that keeps the mark reads only
// what came after it (ADR-0824).
import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { ANSWER_HELD, TURN_ENDED } from "@lervo/session-host-contract";

import {
  openWorkspaceTranscript,
  type TranscriptOpening,
  type TranscriptPlace,
} from "./workspace-transcript-open.js";

/** Bytes of item text and tool detail in one page at most, far below a core-link line's bound. */
export const MAX_PAGE_TEXT_BYTES = 4 * 1024 * 1024;
/** Readers kept between pages; a session host reads one transcript at a time. */
const MAX_CURSORS = 4;

/** Where a later read may start: a mark, and how many of this read's items lie before it. */
export interface TranscriptResume {
  readonly after: string;
  readonly settled: number;
}

export interface TranscriptRead {
  /** Items of the read to skip. */
  readonly offset: number;
  readonly limit: number;
  /** A mark a last page gave: the read starts right after it, and `offset` counts from there. */
  readonly after?: string;
  /** A session the workspace ran before, read instead of its own (ADR-0821). */
  readonly sessionId?: string;
  /** Whether the reader knows the `answer_held` notice, which the pages leave out otherwise. */
  readonly heldAnswers?: boolean;
}

interface Cursor {
  readonly workspaceId: string;
  /** The session read, when not the workspace's own. */
  readonly sessionId: string | undefined;
  readonly after: string | undefined;
  readonly heldAnswers: boolean;
  readonly items: AsyncIterator<HostedTranscriptItem>;
  /** An item read past the previous page's bound. */
  held: HostedTranscriptItem | undefined;
  /** Items the pages gave so far. */
  offset: number;
  /** Items taken from the reader so far, the held one among them. */
  taken: number;
  /** The latest mark the items gave. */
  resume: TranscriptResume | undefined;
}

export interface TranscriptPage {
  items: HostedTranscriptItem[];
  complete: boolean;
  /**
   * On the last page: the read's latest mark, or the read's own `after` with no item settled when
   * it gave none. None when the reader marks nothing.
   */
  resume?: TranscriptResume;
  /** The read's `after` no longer names a point of the transcript; nothing was read. */
  afterLost?: true;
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

/** The code of the notice that follows `item`, or null when its marks lead to none. */
function noticeAfter(
  { content, endsTurn, answerHeld }: HostedTranscriptItem,
  heldAnswers: boolean,
): string | null {
  if (content.kind === "lervo_notice") return null;
  if (endsTurn === true) return TURN_ENDED;
  return answerHeld === true && heldAnswers ? ANSWER_HELD : null;
}

/**
 * The notices that the live conversation records after an item, where the transcript marks the item
 * instead: the session host's `turn_ended` where the agent stopped, so a rebuilt conversation keeps
 * where each turn ended and a reply sent mid-turn stays inside its turn (pli_f6518b82), and
 * `answer_held` after an answer a hook held, only with `heldAnswers` (ADR-0981). The item's resume
 * mark moves to the notice, so a read that resumes there does not add it twice. A cursor forgotten
 * mid-read closes the reader through it, so the reader's file does not stay open.
 */
async function* withNotices(
  items: AsyncIterable<HostedTranscriptItem>,
  heldAnswers: boolean,
): AsyncGenerator<HostedTranscriptItem, void, undefined> {
  for await (const next of items) {
    const code = noticeAfter(next, heldAnswers);
    if (code === null) {
      yield next;
      continue;
    }
    const { resumeAfter, ...item } = next;
    yield item;
    yield {
      content: { kind: "lervo_notice", code, parameters: {} },
      createdAtMs: next.createdAtMs,
      ...(resumeAfter === undefined ? {} : { resumeAfter }),
    };
  }
}

/** The next item of `cursor`'s reader, keeping the latest mark it gives. */
async function take(cursor: Cursor): Promise<HostedTranscriptItem | undefined> {
  const next = await cursor.items.next();
  if (next.done === true) return undefined;
  cursor.taken += 1;
  const after = next.value.resumeAfter;
  if (after !== undefined) cursor.resume = { after, settled: cursor.taken };
  return next.value;
}

/** The mark a complete read gives. */
function resumeOf(cursor: Cursor): TranscriptResume | undefined {
  return (
    cursor.resume ?? (cursor.after === undefined ? undefined : { after: cursor.after, settled: 0 })
  );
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
      place: TranscriptPlace,
    ) => Promise<TranscriptOpening> = openWorkspaceTranscript,
  ) {}

  /**
   * A page of the transcript of the workspace's session, or of `read.sessionId`, a session it ran
   * before: the session host names the one a launch continues (ADR-0821).
   */
  async read(workspaceId: string, read: TranscriptRead): Promise<TranscriptPage> {
    const cursor = await this.cursor(workspaceId, read);
    if (cursor === "none") return { items: [], complete: true };
    if (cursor === "lost") return { items: [], complete: true, afterLost: true };
    const items: HostedTranscriptItem[] = [];
    let bytes = 0;
    for (;;) {
      const next = cursor.held ?? (await take(cursor));
      cursor.held = undefined;
      if (next === undefined) {
        this.forget(cursor);
        const resume = resumeOf(cursor);
        return { items, complete: true, ...(resume === undefined ? {} : { resume }) };
      }
      const size = textBytes(next);
      if (items.length >= read.limit || (items.length > 0 && bytes + size > MAX_PAGE_TEXT_BYTES)) {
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
    { offset, after, sessionId, heldAnswers = false }: TranscriptRead,
  ): Promise<Cursor | "none" | "lost"> {
    const kept = this.cursors.find(
      (cursor) =>
        cursor.workspaceId === workspaceId &&
        cursor.sessionId === sessionId &&
        cursor.after === after &&
        cursor.heldAnswers === heldAnswers &&
        cursor.offset === offset,
    );
    if (kept !== undefined) return kept;
    const opening = await this.open(workspaceId, { sessionId, after });
    if (opening.kind !== "open") return opening.kind;
    const items = withNotices(opening.items, heldAnswers);
    const cursor: Cursor = {
      workspaceId,
      sessionId,
      after,
      heldAnswers,
      items,
      held: undefined,
      offset: 0,
      taken: 0,
      resume: undefined,
    };
    for (let skipped = 0; skipped < offset; skipped += 1)
      if ((await take(cursor)) === undefined) return { ...cursor, offset };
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

// Opens the provider transcript of a workspace's hosted session, whole or after a mark an earlier
// read left (ADR-0824). A mark the core gives names the session it was read from, so a workspace
// whose session changed never resumes another session's transcript.
import {
  hasTranscriptReader,
  hasTranscriptResumer,
  type HostedSessionAdapter,
  type HostedTranscriptItem,
} from "@lervo/adapter-contract";

import { locateWorkspaceSession } from "./workspace-launch-service.js";

export type TranscriptOpening =
  /** The provider keeps no transcript of the session. */
  | { readonly kind: "none" }
  /** The mark no longer names a point of the session's transcript; read it whole. */
  | { readonly kind: "lost" }
  | { readonly kind: "open"; readonly items: AsyncIterable<HostedTranscriptItem> };

const NONE: TranscriptOpening = { kind: "none" };
const LOST: TranscriptOpening = { kind: "lost" };

/** The core's mark: the session's ID and the adapter's own mark in it. */
function coreMark(sessionId: string, after: string): string {
  return Buffer.from(JSON.stringify([sessionId, after])).toString("base64url");
}

function markOf(value: string): { sessionId: string; after: string } | null {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [sessionId, after] = decoded as unknown[];
    return typeof sessionId === "string" && typeof after === "string" ? { sessionId, after } : null;
  } catch {
    return null;
  }
}

/** `items` with each adapter mark as the core's, or with none when the adapter cannot resume. */
async function* marked(
  items: AsyncIterable<HostedTranscriptItem>,
  sessionId: string | null,
): AsyncGenerator<HostedTranscriptItem, void, undefined> {
  for await (const item of items) {
    const { resumeAfter, ...rest } = item;
    yield resumeAfter === undefined || sessionId === null
      ? rest
      : { ...rest, resumeAfter: coreMark(sessionId, resumeAfter) };
  }
}

/** Where a workspace's hosted session runs, and its provider's adapter. */
type LocateSession = (workspaceId: string) => Promise<{
  readonly previous: { readonly sessionId: string };
  readonly workingDirectory: string;
  readonly adapter: HostedSessionAdapter;
}>;

/** Which transcript of a workspace a read opens, and where in it. */
export interface TranscriptPlace {
  /** A session the workspace ran before, read instead of its own (ADR-0821). */
  readonly sessionId: string | undefined;
  /** The core's mark a last page gave; the read starts right after it. */
  readonly after: string | undefined;
}

/**
 * Opens the transcript of a workspace's session, or of `sessionId`, one it ran before, whole or
 * after the core's mark `after`.
 */
export function transcriptOpener(locate: LocateSession) {
  return async (
    workspaceId: string,
    { sessionId, after }: TranscriptPlace,
  ): Promise<TranscriptOpening> => {
    const { previous, workingDirectory, adapter } = await locate(workspaceId);
    const session = { sessionId: sessionId ?? previous.sessionId, workingDirectory };
    const resumes = hasTranscriptResumer(adapter);
    if (after === undefined) {
      if (!hasTranscriptReader(adapter)) return NONE;
      const items = marked(adapter.readTranscript(session), resumes ? session.sessionId : null);
      return { kind: "open", items };
    }
    const mark = markOf(after);
    if (!resumes || mark === null || mark.sessionId !== session.sessionId) return LOST;
    const items = await adapter.resumeTranscript({ ...session, after: mark.after });
    return items === null ? LOST : { kind: "open", items: marked(items, session.sessionId) };
  };
}

export const openWorkspaceTranscript = transcriptOpener(locateWorkspaceSession);

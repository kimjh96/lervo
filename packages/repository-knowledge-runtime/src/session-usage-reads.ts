// ADR-0875: what each hosted provider session spent on a day, from the `resource.usage.recorded`
// events of the project's event store. Only records that name a hosted session are read: the
// resident's own calls are recorded for its work, not for a session.
import type { ProjectStorage } from "@lervo/project-storage";

import type { JudgmentCallTokens } from "./judgment-call-record.js";

const PAGE = 1000;
const TYPE = "resource.usage.recorded";

/** One session's tokens over the window. `partial`: records the provider reported in part. */
export interface SessionUsage {
  sessionDigest: string;
  tokens: JudgmentCallTokens;
  partial: number;
}

/** The sessions a scan read, and the newest event it saw, or null when it saw none. */
export interface SessionUsageScan {
  sessions: SessionUsage[];
  /** The scan read every event of its type after this sequence number. */
  afterSeq: number;
  throughSeq: number | null;
}

interface HostedUsagePayload {
  hostedSession?: { providerSessionDigest: string };
  status?: string;
  usage?: JudgmentCallTokens | null;
}

/** The hosted sessions' usage recorded in `[from, to)`, from the events after `afterSeq`. */
export function scanSessionUsage(
  storage: Pick<ProjectStorage, "events">,
  window: { from: string; to: string; afterSeq: number },
): SessionUsageScan {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const sessions = new Map<string, SessionUsage>();
  let throughSeq: number | null = null;
  for (let afterSeq = window.afterSeq; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [TYPE] });
    for (const event of page) {
      throughSeq = event.seq;
      const at = Date.parse(event.occurredAt);
      const { hostedSession, status, usage } = event.payload as HostedUsagePayload;
      if (at < from || at >= to || hostedSession === undefined || !usage) continue;
      const sessionDigest = hostedSession.providerSessionDigest;
      const session = sessions.get(sessionDigest) ?? {
        sessionDigest,
        tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        partial: 0,
      };
      session.tokens.inputTokens += usage.inputTokens;
      session.tokens.cachedInputTokens += usage.cachedInputTokens;
      session.tokens.outputTokens += usage.outputTokens;
      if (status === "partial") session.partial += 1;
      sessions.set(sessionDigest, session);
    }
    if (page.length < PAGE)
      return { sessions: [...sessions.values()], afterSeq: window.afterSeq, throughSeq };
    afterSeq = page.at(-1)!.seq;
  }
}

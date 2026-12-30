// ADR-0700, ADR-1128: a tool call tells the session's agent what changed of its work, within its own
// share of the hook. An answer that went out without the lines gives back what they claimed. A cold
// process reads a long history over many calls, so the line that says the work is not read yet goes
// out once, until the session reads it.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { deliverWithin, hookWentOn, NOTHING_TO_TELL, type HookDelivery } from "./hook-delivery.js";
import { takeBackUntold, type MissKeeping } from "./hook-delivery-misses.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import type { SessionAgent } from "./session-agent.js";
import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { workChangeBeforeTool, type WorkChangeLines } from "./terminal-work-change.js";
import {
  noteWorkBehind,
  workToldPath,
  workToldPlace,
  workToldSoFar,
} from "./terminal-work-told.js";

const DELIVERY = "work_change";

export interface WorkChangeDelivery {
  readonly ended: HookDelivery<WorkChangeLines>;
  /** Keeps, once the answer is out, what it told the session. */
  shown(): Promise<void>;
}

const nothingKept = async () => undefined;

/** The lines that tell the session's agent its work changed. Never throws. */
export async function workChangeWithinHook(
  session: { evidenceRoot: string; agent: SessionAgent | null } | null,
  provider: TerminalIntegrationProvider,
  {
    providerSessionId,
    subagentId,
  }: Pick<ParsedPreToolUseInput, "providerSessionId" | "subagentId">,
  keeping: MissKeeping,
  rooms: { readonly room: number; readonly emptyRoom: number },
): Promise<WorkChangeDelivery> {
  // A call whose session was not found out has said so already (`checkedKnowledgeAnswer`).
  if (session === null) return { ended: NOTHING_TO_TELL, shown: nothingKept };
  const { evidenceRoot } = session;
  // The read stops at the budget too, so it leaves nothing running for the server to wait on.
  const limitMs = keeping.limits.workChange;
  const deadlineMs = performance.now() + limitMs;
  const work = { delivery: DELIVERY, work: DELIVERY, limitMs } as const;
  const ended = await deliverWithin(work, async (answeredWithout) => {
    const lines = await workChangeBeforeTool({
      ...session,
      provider,
      providerSessionId,
      deadlineMs,
      answeredWithout,
      now: keeping.at,
      ...rooms,
      ...(subagentId === undefined ? {} : { subagentId }),
    });
    if (!answeredWithout.aborted) return lines;
    // pli_fe059a9c: the answer went out without these lines, so what they took goes back.
    if (lines !== null)
      await takeBackUntold(evidenceRoot, DELIVERY, (waitMs) => lines.withheld(waitMs), keeping);
    throw hookWentOn();
  });
  if (ended.status === "told") return { ended, shown: () => ended.told.shown() };
  if (ended.status === "nothing" || ended.unfinished.cause !== "deadline")
    return { ended, shown: nothingKept };
  const path = workToldPath();
  const place = workToldPlace(providerSessionDigest(provider, providerSessionId), evidenceRoot);
  // What does not read is said again; writing the note then says why.
  const { behind } = await workToldSoFar(path, place).catch(() => ({ behind: false }));
  return behind
    ? {
        ended: { status: "unfinished", unfinished: { ...ended.unfinished, repeated: true } },
        shown: nothingKept,
      }
    : { ended, shown: () => noteWorkBehind(path, place, keeping.limits.recordLock) };
}

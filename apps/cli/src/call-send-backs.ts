// What a tool call looks for before its knowledge: what the session's words and the checkout's
// commits were sent back for, and what a call that got no answer left unlooked (ADR-1128). The
// deadline and the order are the answer's (terminal-knowledge-checked-answer.ts).
import {
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  NOTHING_TO_TELL,
  toldOf,
  unfinishedDelivery,
  type HookDelivery,
  type HookDeliveryName,
  type UnfinishedDelivery,
} from "./hook-delivery.js";
import type { MissKeeping } from "./hook-delivery-misses.js";
import { sendBackWithinHook } from "./rule-send-back-delivery.js";
import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { NoEnclosingRepositoryError } from "./terminal-repository-root.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { writtenSendBackWithinHook } from "./written-send-back-delivery.js";

/** Why a call got no answer. */
export interface CallFailure {
  readonly error: unknown;
}

/** Outside every Lervo repository there is nothing to tell, so nothing is left untold there. */
const inNoRepository = (error: unknown): boolean => error instanceof NoEnclosingRepositoryError;

/** What the session's words, and the checkout's commits, were sent back for, as far as it came. */
export class SendBacksOfCall {
  private readonly own: boolean;
  private readonly ended = new Map<HookDeliveryName, HookDelivery<string>>();
  private readonly owed: HookDeliveryName[];

  /** A subagent's call is told none of it. */
  constructor({ subagentId, transcriptPath }: ParsedPreToolUseInput) {
    this.own = subagentId === undefined;
    this.owed = !this.own
      ? []
      : transcriptPath === undefined
        ? ["written_send_back"]
        : ["send_back", "written_send_back"];
  }

  /** Notes how `delivery` ended and gives the reason it denies the call with, or null. */
  async ends(name: HookDeliveryName, delivery: Promise<HookDelivery<string>>) {
    const ended = await delivery;
    this.ended.set(name, ended);
    return toldOf(ended, []);
  }

  /**
   * What the call does not know of its send-backs. `failure` is why the call got no answer: a
   * delivery it had not reached or that still ran then is unfinished for that same reason, and so
   * are the changes of the agent's work when the session was not known by then.
   */
  unfinished(failure: CallFailure | null, sessionKnown: boolean): UnfinishedDelivery[] {
    if (failure !== null && inNoRepository(failure.error)) return [];
    const missed: UnfinishedDelivery[] = [];
    for (const name of this.owed) {
      const ended = this.ended.get(name);
      if (ended !== undefined) toldOf(ended, missed);
      else if (failure !== null) missed.push(unfinishedDelivery(name, failure.error));
    }
    if (this.own && !sessionKnown && failure !== null)
      missed.push(unfinishedDelivery("work_change", failure.error));
    return missed;
  }
}

/**
 * ADR-0854: what judgments of the session's words sent back since its last call, read beside the
 * roots and the session's agent. A subagent's call is not the session agent's to be told.
 */
export function sendBackBefore(
  { transcriptPath, subagentId, providerSessionId }: ParsedPreToolUseInput,
  {
    provider,
    workingDirectory,
    keeping,
    asksPromises,
  }: {
    provider: TerminalIntegrationProvider;
    workingDirectory: string;
    keeping: MissKeeping;
    asksPromises: boolean;
  },
  answering: () => boolean,
): Promise<HookDelivery<string>> {
  if (transcriptPath === undefined || subagentId !== undefined)
    return Promise.resolve(NOTHING_TO_TELL);
  return resolveTerminalRoots(workingDirectory).then(
    ({ evidenceRoot }) =>
      sendBackWithinHook(
        {
          evidenceRoot,
          provider,
          providerSessionId,
          transcriptPath,
          now: keeping.at,
          asksPromises,
        },
        answering,
        keeping.limits,
        keeping.tell,
      ),
    (error: unknown) =>
      inNoRepository(error)
        ? NOTHING_TO_TELL
        : { status: "unfinished", unfinished: unfinishedDelivery("send_back", error) },
  );
}

/** ADR-0968: refused the same way for a line a commit wrote; a subagent's call is not told. */
export async function writtenBefore(
  { subagentId, providerSessionId }: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  roots: Parameters<typeof writtenSendBackWithinHook>[0],
  { keeping, room }: { keeping: MissKeeping; room: number },
  answering: () => boolean,
): Promise<HookDelivery<string>> {
  if (subagentId !== undefined) return NOTHING_TO_TELL;
  return withProcessCostScope("written_send_back", () =>
    writtenSendBackWithinHook(
      roots,
      { provider, providerSessionId },
      keeping.at,
      room,
      answering,
      keeping.limits,
      keeping.tell,
    ),
  );
}

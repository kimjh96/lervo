// ADR-1118: a promise sent back for having no work record is asked again before a call is denied for
// it, when its agent has a record it did not have when the promise was judged. The tool call reads
// only the work changes since then; the check itself runs once the call is answered, beside the
// line check, so no call waits for it.
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  awaitsDelivery,
  checkTurnPromise,
  claimedPromises,
  lastWorkChange,
  promiseStanding,
  readSendBackRecord,
  readTurnTranscript,
  recordedJudgmentAsk,
  SEND_BACK_LOCK_WAIT_MS,
  TURN_TRANSCRIPT_BYTES,
  updateSendBackRecord,
  withPromiseAskedAgain,
  workBroughtSince,
  type OwnerRuleTurnAsk,
  type PromiseAskedAgain,
  type PromiseStanding,
  type RuleSendBack,
  type SendBackSession,
} from "@lervo/repository-knowledge-runtime";

import { LINE_CHECK_JUDGMENT_MS } from "./rule-line-check.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";

/** How long a call waits to claim the promises; past it the next call claims them. */
const CLAIM_LOCK_WAIT_MS = 200;

/** What a denial adds for a promise whose records of now no check has read. */
export const PROMISE_MAY_BE_COVERED =
  "Lervo could not check whether a record opened since covers this promise; if one does, nothing here applies.";

/** Whether the agent of each of `items` that promises something was brought a record since. */
async function broughtSince(
  root: string,
  items: readonly RuleSendBack[],
): Promise<Map<string, boolean>> {
  const storage = await openProjectStorage(root);
  try {
    return new Map(
      items.flatMap(({ id, promise }) =>
        promise === undefined
          ? []
          : [[id, workBroughtSince(storage, promise.agentId, promise.through).length > 0] as const],
      ),
    );
  } finally {
    await storage.close();
  }
}

/**
 * How the promises of `items` stand now, for a hook that waits at most `withinMs`: past that, or
 * when the work changes do not read, it is unknown. A send-back recorded after `items` was read was
 * not looked at, so it waits for the next call. Nothing is read when none promises something.
 */
export async function promiseStandings(
  root: string,
  items: readonly RuleSendBack[],
  now: Date,
  withinMs: number,
): Promise<(item: RuleSendBack) => PromiseStanding> {
  // A promise already being asked, or whose check gave no answer, needs no read.
  const due = items.filter((item) => promiseStanding(item, true, now) === "ask");
  const looked = new Set(items.map(({ id }) => id));
  const brought =
    due.length === 0
      ? null
      : await withinTerminalDeadline(performance.now() + withinMs, "promise_records", () =>
          broughtSince(root, due),
        ).catch(() => null);
  return (item) =>
    item.promise !== undefined && !looked.has(item.id)
      ? "asking"
      : promiseStanding(item, brought?.get(item.id) ?? null, now);
}

export interface PromiseCheckInput extends SendBackSession {
  evidenceRoot: string;
  reading: KnowledgeDeliveryReading;
}

export interface PromiseCheckPorts {
  openAsk: OpenTurnJudgmentAsk;
  now(): Date;
  /** The `performance.now()` clock the check's deadline is on. */
  clock(): number;
}

type Claimed = ReturnType<typeof claimedPromises>["claimed"][number];

/** The message that promised, whole; null when the transcript does not show it any more. */
async function promisingMessage(
  item: Claimed,
  reading: KnowledgeDeliveryReading,
): Promise<string | null> {
  // A last message with no place was not in the stretch the judgment read, so it comes after it.
  const start = item.at ?? item.range?.end;
  if (item.path === null || start === undefined) return null;
  const read = await readTurnTranscript(item.path, start, start + TURN_TRANSCRIPT_BYTES);
  const messages = read === null ? [] : (reading.turnMessages?.call(reading, read.lines) ?? []);
  for (const entry of messages)
    if (entry.kind === "text" && entry.text.includes(item.promise.quotes[0]!)) return entry.text;
  return null;
}

/**
 * Asks each promise of one send-back again, with the records brought since alone: a check already
 * found that none of the others covers it, and an agent can hold hundreds of them.
 */
async function askedAgain(
  item: Claimed,
  message: string | null,
  { openWork, through }: { openWork: ReturnType<typeof workBroughtSince>; through: number | null },
  ask: OwnerRuleTurnAsk,
): Promise<PromiseAskedAgain> {
  if (through === null || message === null) return { status: "unasked" };
  const checks = await Promise.all(
    item.promise.quotes.map((quote) =>
      checkTurnPromise(ask, { lastMessage: message, quote, openWork }),
    ),
  );
  if (checks.includes(null)) return { status: "unasked" };
  return {
    status: "asked",
    uncovered: item.promise.quotes.filter((_, at) => checks[at]!.verdict === "violation"),
    through,
  };
}

/** What one call's check did: nothing was due, or how many send-backs it asked again. */
export type PromiseCheckResult = { asked: number };

/**
 * Asks the session's waiting promises again when a record was brought since. Throws when the
 * record or the store cannot be read; a claim it leaves is told as unknown once it is old.
 */
export async function askPromisesAgain(
  input: PromiseCheckInput,
  ports: PromiseCheckPorts,
): Promise<PromiseCheckResult> {
  const { evidenceRoot, provider, providerSessionId, reading } = input;
  const session = { provider, providerSessionId };
  const waiting = ((await readSendBackRecord(evidenceRoot, session))?.sendBacks ?? []).filter(
    (item) => awaitsDelivery(item) && promiseStanding(item, true, ports.now()) === "ask",
  );
  if (waiting.length === 0) return { asked: 0 };
  const brought = await broughtSince(evidenceRoot, waiting);
  const due = new Set(waiting.flatMap(({ id }) => (brought.get(id) === true ? [id] : [])));
  if (due.size === 0) return { asked: 0 };
  const claimed = await updateSendBackRecord(
    evidenceRoot,
    session,
    (current) => {
      if (current === null) return { record: null, result: [] };
      const claim = claimedPromises(current, due, ports.now());
      return { record: claim.claimed.length === 0 ? null : claim.record, result: claim.claimed };
    },
    { waitMs: CLAIM_LOCK_WAIT_MS },
  );
  if (claimed.length === 0) return { asked: 0 };
  const storage = await openProjectStorage(evidenceRoot);
  let read;
  try {
    read = await Promise.all(
      claimed.map(async (item) => {
        // Read first, so a record brought between the two reads is asked with again, never missed.
        const through = lastWorkChange(storage);
        const openWork = workBroughtSince(storage, item.promise.agentId, item.promise.through);
        const records = { openWork, through };
        const message = await promisingMessage(item, reading).catch(() => null);
        return { item, message, records };
      }),
    );
  } finally {
    await storage.close();
  }
  const bound = await ports.openAsk(provider, ports.clock() + LINE_CHECK_JUDGMENT_MS);
  const results = await Promise.all(
    read.map(async ({ item, message, records }) => {
      const ask = recordedJudgmentAsk({
        root: evidenceRoot,
        ask: bound.ask,
        call: {
          source: "promise_check",
          ...bound.judge,
          sessionDigest: sha256(providerSessionId),
          turnKey: item.turn?.key ?? null,
          wordsEnd: null,
        },
        now: ports.now,
      });
      const claim = { id: item.id, asking: item.promise.asking! };
      return { claim, result: await askedAgain(item, message, records, ask) };
    }),
  );
  await updateSendBackRecord(
    evidenceRoot,
    session,
    (current) => {
      if (current === null) return { record: null, result: undefined };
      const next = results.reduce(
        (record, { claim, result }) => withPromiseAskedAgain(record, claim, result, ports.now()),
        current,
      );
      return { record: next === current ? null : next, result: undefined };
    },
    { waitMs: SEND_BACK_LOCK_WAIT_MS },
  );
  return { asked: claimed.length };
}

/**
 * Starts the check of a call already answered, without waiting for it. Its reads drain with the
 * hook's slot; from its first provider call it is parked as `promise_check`. Never rejects.
 */
export function startPromiseCheck(
  roots: Promise<{ evidenceRoot: string }>,
  call: Omit<PromiseCheckInput, "evidenceRoot">,
  ports: PromiseCheckPorts,
): Promise<PromiseCheckResult | "failed"> {
  return parkedTurnJudgment(
    ports.openAsk,
    async (openAsk) => {
      try {
        const { evidenceRoot } = await roots;
        return await askPromisesAgain({ ...call, evidenceRoot }, { ...ports, openAsk });
      } catch {
        return "failed" as const;
      }
    },
    "promise_check",
  );
}

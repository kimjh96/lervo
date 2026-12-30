// ADR-0700: a turn is never cut off when its work changes, yet its agent should not finish work
// that is no longer its own. When somebody else drops, puts aside, closes, hands on, or stops the
// record a turn is for, the agent's next tool call says so, once, beside the rules it brings; an
// answer to the agent's question is said with its words, so the turn does not ask again
// (pli_d1c21572). A change to the agent's other records, in any conversation, is said beside it
// (pli_98646d07, terminal-work-elsewhere.ts). A call that came for the agent while the turn runs,
// such as a result from below, is told first with the text it would start a turn with, once
// (pli_e6d6146a, work-turn-offers.ts); the turn's end records it as called.
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  answeredBy,
  finishedByOwnSession,
  sameParty,
  stillToTell,
  workChangedElsewhere,
  type TerminalIntegrationProvider,
  type WorkReadFrom,
  type WorkAgent,
  type WorkElsewhere,
  type WorkLedger,
  type WorkRecord,
  withProcessCostScope as step,
} from "@lervo/repository-knowledge";
import { readWorkLedgerWithin } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchOfSession, hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { hookWentOn } from "./hook-delivery.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import type { SessionAgent } from "./session-agent.js";
import { answerText, readAnswer } from "./work-answer-words.js";
import { workLine } from "./work-command-text.js";
import {
  actor,
  became,
  who,
  workElsewhereText,
  type AnswerWords,
} from "./terminal-work-elsewhere.js";
import { keepWorkTold, workToldPath, workToldSoFar } from "./terminal-work-told.js";
import { callForms, type CallForm } from "./work-call-forms.js";
import { WorkOffers, type OfferTake, type WorkOffer } from "./work-turn-offers.js";

/** What heads the calls that came for the agent while its turn runs (ADR-0700). */
const CALLS_HEAD =
  "Lervo work came to you while this turn runs; it is yours as if Lervo had called you after the turn:";

/** A change somebody else made to the record a session's turn is for, not told yet. */
export interface ChangedWork {
  readonly itemId: string;
  readonly revision: number;
  readonly text: string;
}

/** What became of the record, said to the agent whose turn is for it; null when nothing left it. */
function whatBecame(
  ledger: WorkLedger,
  itemId: string,
  agent: WorkAgent,
  words: AnswerWords,
): string | null {
  const record = ledger.records.get(itemId)!;
  const by = ledger.causedBy.get(itemId) ?? { kind: "owner" };
  const forOwner = ledger.forOwner.has(itemId);
  // pli_9659098b: the agent's other session gave the result, not somebody else.
  if (finishedByOwnSession(record, by, agent)) return became.finished(by);
  if (record.state === "cancelled") return became.dropped(by, forOwner);
  if (record.state === "aside") return became.aside(by, forOwner);
  if (record.state === "done")
    return `${actor(by, forOwner)} closed it; nothing more is asked of it.`;
  if (record.stopped !== null) return became.stopped();
  const worker = record.worker.agentId;
  // A turn for a result is its requester's; only the worker's turn loses the work to another.
  if (!sameParty(record.worker, agent) && !sameParty(record.requester, agent))
    return `${actor(by, forOwner)} handed it to ${worker}; leave it to them.`;
  if (!sameParty(record.with, agent)) return `it is with ${who(record.with)} now.`;
  const answerer = answeredBy(ledger, record);
  if (answerer !== null) return answerText(became.answered(answerer), words.get(itemId) ?? null);
  return null;
}

/** The change to tell the session's agent, read from one copy of the ledger. */
export function workChangeOf(
  ledger: WorkLedger,
  sessionDigest: string,
  agent: WorkAgent,
  words: AnswerWords = new Map(),
): ChangedWork | null {
  const call = ledger.sessions.get(sessionDigest);
  const record = call === undefined ? undefined : ledger.records.get(call.itemId);
  if (record === undefined || record.revision <= call!.revision) return null;
  const by = ledger.causedBy.get(record.itemId);
  if (by !== undefined && sameParty(by, agent)) return null;
  const what = whatBecame(ledger, record.itemId, agent, words);
  return what === null
    ? null
    : {
        itemId: record.itemId,
        revision: record.revision,
        text: `Lervo work changed while you work on it:\n${workLine(record, what)}`,
      };
}

/**
 * The session and what it was told: its digest, where its launch left the records, the file, the
 * calls offered to it, and when this tool call is.
 */
interface Told {
  readonly digest: string;
  /**
   * Before its first read, a session is told what changed after its launch: after the change count
   * its launch record holds, or, for a record without one, after its time (pli_e0cb9916).
   */
  readonly launched: WorkReadFrom | null;
  readonly path: string;
  readonly offers: WorkOffers;
  readonly now: string;
  /** Past it, on `performance.now()`'s clock, the take waits no longer for the offers' file. */
  readonly deadlineMs: number;
  /** Aborted once the hook answered without these lines: no call is taken after that. */
  readonly answeredWithout: AbortSignal | undefined;
  /**
   * The characters the hook's answer has left for these lines under the provider's limit
   * (pli_88758379): a call that does not fit is left for a later hook or for after the turn.
   */
  readonly room: number;
  /** The most characters an answer with nothing else in it has for these lines. */
  readonly emptyRoom: number;
}

/** A call an answer tells, in the form it tells it. */
interface ToldForm extends Pick<WorkOffer, "itemId" | "revision">, CallForm {}

/** How long a call waits for an answer with room to tell it before one gives notice of it. */
const NOTICE_WAIT_MS = 60_000;

/** What parts the lines a hook adds: each part counts it toward the room. */
const LINES_SEPARATOR = "\n\n";

/** The lines a pre-tool hook adds, and what to keep once its answer is out. */
export interface WorkChangeLines {
  readonly text: string;
  /**
   * Keeps what the text tells as told; called only after the answer is out (ADR-0700), so an answer
   * that went out without the text leaves all of it for the next hook.
   */
  shown(): Promise<void>;
  /**
   * Puts the calls the text tells back for the next hook; called when the answer went out without
   * the text (pli_fe059a9c).
   */
  withheld(): Promise<void>;
}

/**
 * The calls offered to the session that the records still call for, each taken once, under one
 * head (ADR-0700). Taken last, waiting no longer than the time left and taking nothing once the hook
 * answered without them, so they stay for the next. A call taken is told only by `shown`, and an
 * answer that went out without it puts it back (`withheld`), so a late answer loses none. A call is
 * told in the fullest of its forms with which the very text the hook would add, the calls before it
 * included, fits the room (pli_c4d9db32); one no form of which fits stays offered (pli_88758379), and
 * so does one offered within the last minute that an emptier answer could tell. The text is measured
 * whole, since a call can change the lines beside it: the record it tells leaves the other records'
 * list, and a line that list hid may then show.
 */
async function callsTaken(
  ledger: WorkLedger,
  told: Told,
  textOf: (calls: readonly ToldForm[]) => string | null,
): Promise<readonly ToldForm[]> {
  const chosen: ToldForm[] = [];
  const decide = (offer: WorkOffer, before: ReadonlySet<string>): OfferTake => {
    if (!stillToTell(ledger, offer)) return "drop";
    const { itemId, revision } = offer;
    const wordsShown = new Set([
      ...before,
      ...chosen.flatMap(({ ownerWordsShown }) => ownerWordsShown),
    ]);
    const forms = callForms(offer, wordsShown).map((each): ToldForm => ({
      itemId,
      revision,
      ...each,
    }));
    // A notice costs the agent a command, so a call an emptier answer could tell waits for one first.
    const later =
      Date.parse(told.now) - Date.parse(offer.offeredAt) < NOTICE_WAIT_MS &&
      forms.some((each) => each.tells && callsText([each]).length <= told.emptyRoom);
    const form = forms.find(
      (each) => (each.tells || !later) && (textOf([...chosen, each])?.length ?? 0) <= told.room,
    );
    if (form === undefined) return "leave";
    chosen.push(form);
    return "take";
  };
  await told.offers.take(told.digest, decide, {
    waitMs: told.deadlineMs - performance.now(),
    ...(told.answeredWithout === undefined ? {} : { answeredWithout: told.answeredWithout }),
  });
  return chosen;
}

/** The calls under their head. */
const callsText = (calls: readonly ToldForm[]): string =>
  [CALLS_HEAD, ...calls.map(({ text }) => text)].join(LINES_SEPARATOR);

/**
 * The text a hook adds with these calls: the calls under their head, the turn's own line, and the
 * other records' lines without the records the calls tell, each part once.
 */
function linesText(
  calls: readonly ToldForm[],
  own: string | null,
  read: readonly WorkElsewhere[],
  self: WorkAgent,
  words: AnswerWords,
): string | null {
  const called = new Set(calls.map(({ itemId }) => itemId));
  const parts = [
    calls.length === 0 ? null : callsText(calls),
    own,
    workElsewhereText(
      read.filter(({ record }) => !called.has(record.itemId)),
      self,
      words,
    ),
  ].filter((text) => text !== null);
  return parts.length === 0 ? null : parts.join(LINES_SEPARATOR);
}

/**
 * The lines for the calls that came for the agent, for the turn's own record, and for the agent's
 * other records, each told once; a record a call told is not said again beside it.
 */
async function linesOf(
  ledger: WorkLedger,
  self: WorkAgent,
  told: Told,
): Promise<WorkChangeLines | null> {
  const { digest, path } = told;
  const turnItemId = ledger.sessions.get(digest)?.itemId ?? null;
  const before = await workToldSoFar(path, digest);
  // pli_98646d07: read by the store's order, never by clock; before the first read, by launch time.
  const from = before.seen === undefined ? told.launched : { after: before.seen };
  const read =
    from === null || before.seen === ledger.changes
      ? []
      : workChangedElsewhere(ledger, { agent: self, turnItemId, from });
  const answered = read.flatMap(({ record, change }) => (change === "answered" ? [record] : []));
  const turn = turnItemId === null ? undefined : ledger.records.get(turnItemId);
  if (turn !== undefined && answeredBy(ledger, turn) !== null) answered.push(turn);
  const words = await answersRead(ledger, answered);
  const change = workChangeOf(ledger, digest, self, words);
  const key = change === null ? undefined : `${change.itemId}@${change.revision}`;
  const own = change === null || key === before.key ? null : change.text;
  const keep = (options?: { waitMs: number }) =>
    keepWorkTold(path, digest, { ...(own === null ? {} : { key }), seen: ledger.changes }, options);
  // One builder both measures the calls and makes the text, so what is counted is what is said.
  const textOf = (calls: readonly ToldForm[]) => linesText(calls, own, read, self, words);
  const taken = await callsTaken(ledger, told, textOf);
  const text = textOf(taken);
  if (text === null) {
    // How far it read only spares the next call; one that cannot keep it reads the same again.
    if (before.seen !== ledger.changes)
      await keep({ waitMs: Math.max(0, told.deadlineMs - performance.now()) }).catch(
        () => undefined,
      );
    return null;
  }
  return {
    text,
    shown: async () => {
      await Promise.all([keep(), told.offers.shown(digest, taken, told.now)]);
    },
    withheld: () => told.offers.putBack(digest, taken),
  };
}

/**
 * The answers kept with the answered records the lines name, each by its answerer, read before the
 * lines are built (pli_d1c21572); a record without one is said without it.
 */
async function answersRead(
  ledger: WorkLedger,
  records: readonly WorkRecord[],
): Promise<AnswerWords> {
  const read = await Promise.all(
    records.map(async (record) => {
      const by = answeredBy(ledger, record);
      return [record.itemId, by === null ? null : await readAnswer(record, by)] as const;
    }),
  );
  return new Map(read);
}

/**
 * The lines a pre-tool hook adds for the session, or null for none. It throws when it could not
 * find out: a ledger or file that does not read, or a ledger not read to its end in time. Nothing
 * is kept as told then, so the next call tells it.
 */
export async function workChangeBeforeTool(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agent: SessionAgent | null;
  toldPath?: string;
  /**
   * When the ledger read stops, on `performance.now()`'s clock: past it this throws, and the next
   * hook goes on from where this read stopped. None reads to the end.
   */
  deadlineMs?: number;
  /** Aborted once the hook answered without these lines; past it, no call is taken. */
  answeredWithout?: AbortSignal;
  /** When this tool call is: a call it tells is kept as told then, once its answer is out. */
  now: Date;
  /** The calls offered to running turns; the host's own when none is given. */
  offers?: WorkOffers;
  /** The characters the hook's answer leaves for these lines; none sets no bound. */
  room?: number;
  /** What they leave an answer with nothing else in it; `room` when none is given. */
  emptyRoom?: number;
  /**
   * The subagent that made the call, if one did. The lines are the session's agent's, and that
   * agent never sees what a subagent's call is told, so such a call tells nothing and takes no
   * offer (Bora, #1714).
   */
  subagentId?: string;
}): Promise<WorkChangeLines | null> {
  const { agent } = input;
  if (agent === null || agent.conversationId === null || input.subagentId !== undefined)
    return null;
  const self: WorkAgent = {
    kind: "agent",
    agentId: agent.agentId,
    workspaceId: agent.conversationId,
  };
  const digest = providerSessionDigest(input.provider, input.providerSessionId);
  // Named scopes, so a context server that exits while one runs can say which.
  const ledger = await step("ledger", async (): Promise<WorkLedger | null> => {
    const storage = await openReadOnlyProjectStorage(input.evidenceRoot);
    try {
      return await readWorkLedgerWithin(storage, input.deadlineMs ?? Number.POSITIVE_INFINITY);
    } finally {
      await storage.close();
    }
  });
  // A cold process reads the history over several calls; until it is read, the call says so.
  if (ledger === null) throw hookWentOn();
  const launch = await step("launch", () =>
    hostedLaunchOfSession(hostedLaunchRecordsPath(), input.provider, input.providerSessionId),
  );
  const path = input.toldPath ?? workToldPath();
  const launched =
    launch === null
      ? null
      : launch.workChanges === undefined
        ? { since: launch.preparedAt }
        : { after: launch.workChanges };
  return await step("lines", () =>
    linesOf(ledger, self, {
      digest,
      launched,
      path,
      offers: input.offers ?? new WorkOffers(),
      now: input.now.toISOString(),
      deadlineMs: input.deadlineMs ?? Number.POSITIVE_INFINITY,
      answeredWithout: input.answeredWithout,
      room: input.room ?? Number.POSITIVE_INFINITY,
      emptyRoom: input.emptyRoom ?? input.room ?? Number.POSITIVE_INFINITY,
    }),
  );
}

// ADR-0854: the one way a judgment of a session's words reaches its send-back record. The line
// check at a tool call, a `Stop`, a second `Stop`, and the resident's later judgments all call
// `sendBackJudgedWords`; a turn judgment's result becomes the judged words in `judgedTurnWords`,
// so no writer decides per rule or per language what goes back.
import type { OwnerRuleTurnJudgment } from "./owner-rule-turn-judge.js";
import type { TurnJudgmentEntry, TurnJudgmentViolation } from "./owner-rule-turn-judgment-entry.js";
import {
  emptySendBackRecord,
  withJudgedWords,
  type JudgedWords,
  type PromiseWork,
  type RuleSendBackRecord,
  type RuleSendBackTurnPart,
} from "./owner-rule-send-back-record.js";
import {
  readSendBackRecord,
  updateSendBackRecord,
  type SendBackSession,
} from "./owner-rule-send-back-store.js";

/** How long a writer waits for the send-back lock; past it the judgment stays recorded only. */
export const SEND_BACK_LOCK_WAIT_MS = 2_000;

const changes = (record: RuleSendBackRecord, judged: JudgedWords) =>
  JSON.stringify(withJudgedWords(record, judged).sendBacks) !== JSON.stringify(record.sendBacks);

/**
 * Applies one judgment to the session's record: what it settles and what it adds. Takes no lock
 * and writes nothing when it changes nothing as the record reads now, so a session whose words
 * broke nothing keeps no file. A send-back delivered after that read is settled by a later
 * judgment, or stays pending; it is never counted kept. Returns whether it wrote. Throws when the
 * record is locked past `waitMs` or cannot be read.
 */
export async function sendBackJudgedWords(
  root: string,
  session: SendBackSession,
  judged: JudgedWords,
  options: { waitMs?: number } = {},
): Promise<boolean> {
  const now = await readSendBackRecord(root, session);
  if (!changes(now ?? emptySendBackRecord(session.provider, judged.now), judged)) return false;
  return updateSendBackRecord(
    root,
    session,
    (current) => {
      const before = current ?? emptySendBackRecord(session.provider, judged.now);
      const changed = changes(before, judged);
      return { record: changed ? withJudgedWords(before, judged) : null, result: changed };
    },
    { waitMs: options.waitMs ?? SEND_BACK_LOCK_WAIT_MS },
  );
}

/** The provider session a turn's entry was recorded for; null when the entry does not name it. */
export function sendBackSessionOf(entry: TurnJudgmentEntry): SendBackSession | null {
  if (entry.session === undefined) return null;
  if (entry.provider !== "claude" && entry.provider !== "codex") return null;
  return { provider: entry.provider, providerSessionId: entry.session.id };
}

/**
 * A judgment of a stretch of the session's words as judged words: the rules it finished, each
 * with its text, what it confirmed, and `send`, the confirmed violations no hold told the agent. A
 * judgment that did not finish judges nothing, so it settles and adds nothing: null.
 */
export function judgedWords(input: {
  source: JudgedWords["source"];
  turn?: JudgedWords["turn"];
  stretch: { path: string; start: number; end: number } | null;
  rules: readonly { ruleId: string; text: string }[];
  judgment: OwnerRuleTurnJudgment;
  send: readonly TurnJudgmentViolation[];
  /** The records its promises were judged against; null when it was given none to read. */
  work?: PromiseWork | null;
  words: boolean;
  now: Date;
}): JudgedWords | null {
  const { judgment } = input;
  if (judgment.status !== "judged") return null;
  const finished = new Set(
    judgment.rules.filter((rule) => rule.result !== "unchecked").map((rule) => rule.ruleId),
  );
  const quote = ({ ruleId, quote: words, at }: TurnJudgmentViolation) => ({
    ruleId,
    quote: words,
    ...(at === undefined ? {} : { at }),
  });
  const places = judgment.places;
  return {
    source: input.source,
    path: input.stretch?.path ?? null,
    range: input.stretch === null ? null : { start: input.stretch.start, end: input.stretch.end },
    ...(input.turn === undefined ? {} : { turn: input.turn }),
    ...(places === null ? {} : { places: { from: places.from, messages: places.messages } }),
    subjects: new Map(
      input.rules.flatMap((rule) =>
        finished.has(rule.ruleId) || judgment.violations.some((v) => v.ruleId === rule.ruleId)
          ? [[rule.ruleId, rule.text] as const]
          : [],
      ),
    ),
    violations: judgment.violations.map(quote),
    send: input.send.map(quote),
    ...(input.work == null || judgment.promises.length === 0
      ? {}
      : { promise: { ...input.work, quotes: judgment.promises } }),
    words: input.words,
    now: input.now,
  };
}

/** A turn judgment as judged words, recorded on the entry's turn part. */
export function judgedTurnWords(input: {
  entry: Pick<TurnJudgmentEntry, "turnKey">;
  part: RuleSendBackTurnPart;
  stretch: { path: string; start: number; end: number } | null;
  rules: readonly { ruleId: string; text: string }[];
  judgment: OwnerRuleTurnJudgment;
  send: readonly TurnJudgmentViolation[];
  work: PromiseWork | null;
  now: Date;
}): JudgedWords | null {
  const { entry, part, ...rest } = input;
  // A judged turn always had words to judge: its messages, or its last message.
  return judgedWords({
    ...rest,
    source: "turn_judgment",
    turn: { key: entry.turnKey, part },
    words: true,
  });
}

/**
 * Sends back what a turn judgment found, for the session its entry names. Never throws: the
 * judgment is recorded on the entry whatever happens here, and a send-back that could not be
 * written is reported as `unwritten`, so the caller can say so.
 */
export async function sendBackTurnJudgment(
  root: string,
  entry: TurnJudgmentEntry,
  judged: JudgedWords | null,
  options: { waitMs?: number } = {},
): Promise<"written" | "unchanged" | "no_session" | "unwritten"> {
  if (judged === null) return "unchanged";
  const session = sendBackSessionOf(entry);
  if (session === null) return "no_session";
  try {
    return (await sendBackJudgedWords(root, session, judged, options)) ? "written" : "unchanged";
  } catch {
    return "unwritten";
  }
}

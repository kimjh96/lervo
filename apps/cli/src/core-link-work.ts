// The core link's decoders and the work records (ADR-0700): what a decoder says of a session's turn
// goes to the work link, and the turns the records ask for ride the answer.
import {
  reportsAnswerEnds,
  reportsRetold,
  reportsBackground,
  reportsTurnEnds,
  reportsUptakes,
  type HostedBackgroundTask,
  type HostedDecodedEvent,
  type HostedStreamDecoder,
} from "@lervo/adapter-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import { sha256 } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { answerWithin, KEEP_WAIT_MS, TURN_END_WAIT_MS, within } from "./core-link-wait.js";
import type { TurnReport, WatchTurns } from "./core-link-turn-push.js";
import type { RoomDelivery } from "./room-delivery.js";
import { isDeliveredTurn } from "./room-envelope.js";
import type { DeliverySenders, LastWorked } from "./room-link.js";
import type { CoreLinkHandlers } from "./core-link-handlers.js";
import type { TurnPlace, WorkLink } from "./work-link.js";
import type { SessionOpening } from "./work-turn-pauses.js";
import { WorkNotices } from "./work-notices.js";
import { failureShown, saveFailureLine } from "./work-save-failures.js";

/** What a `decoder.send` names. */
export interface SentIds {
  readonly deliveryId?: string | undefined;
  readonly messageId?: string | undefined;
  /** When the owner pressed Send. */
  readonly pressedAtMs?: number | undefined;
}

/** The turns the records ask for once a session's output ended a turn. */
export type WorkDue = {
  readonly sessionId: string;
  readonly turns: Promise<readonly RoomDelivery[]>;
  /** Where the output stood when it arrived, so that a late end can be traced from its log line. */
  readonly place: TurnPlace;
} | null;

export class CoreLinkWork {
  /** This app tells of each stop itself (`session.stopped`). */
  private tells = false;
  /** This app reads the `work_next` line, as its `turns.watch` says. */
  private readsNextSteps = false;
  /** Sessions told `work_turn_late`, until one of their ends is held within the bound. */
  private readonly late = new Set<string>();

  /** Absent, this core keeps no records and starts no turns. */
  private readonly link: WorkLink | undefined;
  /** What each session's conversation is still to be shown. */
  private readonly notices: WorkNotices;

  constructor(
    private readonly handlers: Pick<
      CoreLinkHandlers,
      "workLink" | "keepOwnerWords" | "settleOwnerWords" | "keptNotices" | "report"
    >,
    private readonly track: (task: Promise<void>) => void,
  ) {
    this.notices = new WorkNotices(Date.now, handlers.keptNotices);
    this.link = handlers.workLink?.((sessionId, code, shown) => {
      // An app that does not read `work_next` would show it as an unknown warning (ADR-0731).
      if (code === "work_next" && !this.readsNextSteps) return;
      this.notices.add(sessionId, code, shown);
    });
  }

  /** The lines that ride the session's answer. */
  lines(sessionId: string | undefined): HostedDecodedEvent[] {
    return this.notices.lines(sessionId);
  }

  /** How a message went, told before the app asks for turns. */
  readonly reported = (report: TurnReport): Promise<boolean> =>
    this.passReport(report, () => this.link?.reported(report) ?? Promise.resolve(false));

  /**
   * The report goes on whatever becomes of the owner's words: they become a rule candidate only
   * when their agent got them, and a failure to queue them is shown in the conversation.
   */
  private async passReport(
    { deliveryId: messageId, outcome, sessionId }: TurnReport,
    pass: () => Promise<boolean>,
  ): Promise<boolean> {
    const known = await pass();
    if (messageId.startsWith("msg_") && this.handlers.settleOwnerWords !== undefined)
      await this.handlers.settleOwnerWords({ messageId, outcome }).catch((error: unknown) => {
        this.wordsUnsaved(sessionId, error);
      });
    return known;
  }

  /** How an app watches the turns the core starts by itself. */
  watchTurns(): WatchTurns | undefined {
    const { link } = this;
    if (link === undefined) return undefined;
    return (push, sessions, write) => {
      // An app that does not say it reads them would drop the link on a message it does not know.
      if (sessions.notices === true) this.track(this.notices.sendWith(write));
      this.readsNextSteps = sessions.notices === true && sessions.nextSteps === true;
      const watch = link.watch(push, sessions);
      return {
        ...watch,
        reported: (report) => this.passReport(report, () => watch.reported(report)),
      };
    };
  }

  /**
   * A turn is written to a session with `give`. The owner's words, which an app numbers and which an
   * older one sends with no delivery, go only once they are kept, for their record and for the
   * owner's rules: a core that stops before gives nothing, and the app says that they were not sent.
   */
  sent(
    sessionId: string | undefined,
    { deliveryId, messageId, pressedAtMs }: SentIds,
    text: string,
    give: () => void,
  ): void {
    const owner = deliveryId === undefined && !isDeliveredTurn(text);
    const words = this.ownerSaid(sessionId, messageId, text, null, pressedAtMs);
    const kept =
      sessionId === undefined
        ? null
        : (this.link?.sent(sessionId, deliveryId, owner, text, messageId, pressedAtMs) ?? null);
    if (kept === null && words === null) give();
    else this.track(within(Promise.all([kept, words]), KEEP_WAIT_MS).then(give));
  }

  /**
   * The owner answered a question with choices, in the turn that asked it: no record is made, and
   * `give` follows once the words are kept.
   */
  answered(
    sessionId: string | undefined,
    messageId: string | undefined,
    answers: Readonly<Record<string, string>>,
    give: () => void,
  ): void {
    const said = Object.values(answers).join("\n");
    const words = this.ownerSaid(sessionId, messageId, said, Object.keys(answers).join("\n"));
    if (words === null) give();
    else this.track(within(words, KEEP_WAIT_MS).then(give));
  }

  /** Only what the app numbered is the owner's. Settles when it is kept, or shown as not kept. */
  private ownerSaid(
    sessionId: string | undefined,
    messageId: string | undefined,
    text: string,
    question: string | null,
    pressedAtMs?: number,
  ): Promise<void> | null {
    if (sessionId === undefined || messageId === undefined) return null;
    const words = { sessionId, messageId, text, question, pressedAtMs };
    const kept = this.handlers.keepOwnerWords?.(words);
    return kept?.catch((error: unknown) => this.wordsUnsaved(sessionId, error)) ?? null;
  }

  /**
   * The owner's words were not kept for their rules, after the second try (`owner-words.ts`): the
   * log says why, and the conversation shows the failure's fixed code when it carries one. Before
   * this the error was dropped, and the line said only that they were not kept (pli_13092416).
   */
  private wordsUnsaved(sessionId: string | null, error: unknown): void {
    this.handlers.report?.(saveFailureLine("owner_words_unsaved", 2, error));
    if (sessionId !== null) this.notices.add(sessionId, "owner_words_unsaved", failureShown(error));
  }

  /** The whole of a message of which nobody knows whether its agent got it. */
  async message(messageId: string): Promise<object> {
    const text = await this.link?.message(messageId);
    if (text == null) throw new CommandFailure("message_unknown", "The core has no such message.");
    return { text };
  }

  /** The session's decoder opened, and its session host heard of its settings (ADR-1076). */
  opened(sessionId: string, provider: string, opening: SessionOpening): void {
    if (this.link !== undefined) this.track(this.link.opened(sessionId, provider, opening));
  }

  /** An app that does not tell of a stop asks the provider to stop, which says the same. */
  interrupted(sessionId: string | undefined): void {
    if (sessionId !== undefined && !this.tells) void this.link?.stop(sessionId);
  }

  /** The owner pressed stop, answered once it is saved. */
  async stopped(sessionId: string): Promise<object> {
    this.tells = true;
    if (this.link === undefined || (await this.link.stop(sessionId))) return {};
    throw new CommandFailure("work_stop_unsaved", "The stop holds, but it could not be saved.");
  }

  /**
   * The session's process ended. A late stretch ends with it: a session resumed under its ID is
   * told its next late end again, and the set holds only sessions that live (pli_de01bf8e).
   */
  exited(sessionId: string): void {
    this.late.delete(sessionId);
    this.link?.exited(sessionId);
  }

  /**
   * The app asked another process for the turns (`turns.unwatch`, pli_3c8d04bb): this one gives no
   * call from now on and says so once in its log, so a call it held is traced to the process asked.
   */
  unwatch(): object {
    this.link?.unwatch();
    this.handlers.report?.("work_calls_unwatched");
    return {};
  }

  /**
   * A turn of the session ended on the core this one replaced, or, `unread`, where no core read its
   * end; answered once it is passed on.
   */
  async turnEnded(sessionId: string, unread: boolean): Promise<object> {
    if (unread) await this.link?.endedUnread(sessionId);
    else await this.link?.endedElsewhere(sessionId);
    return {};
  }

  /** The turns the records ask for once this output ended a turn; null when it ended none. */
  due(
    sessionId: string | undefined,
    decoder: HostedStreamDecoder,
    events: readonly HostedDecodedEvent[],
    background: readonly HostedBackgroundTask[] | null,
  ): WorkDue {
    // Taken also where nothing follows the turns, since an untaken list would only grow.
    const retold = reportsRetold(decoder) ? decoder.takeRetold() : [];
    const uptakes = reportsUptakes(decoder) ? decoder.takeUptakes() : null;
    if (this.link === undefined || sessionId === undefined) return null;
    const ends = reportsTurnEnds(decoder) ? decoder.takeTurnEnds() : [];
    // An app that did not ask for them leaves them with the decoder.
    const said = background ?? (reportsBackground(decoder) ? decoder.takeBackground() : null);
    // A watch may run for ever, so it never keeps a turn from having ended.
    const tasks = said?.filter(({ kind }) => kind !== "monitor").length ?? null;
    const answers = reportsAnswerEnds(decoder) ? decoder.takeAnswerEnds() : [];
    // Read before the output is passed on, which ends the turn and queues its own steps.
    const place = this.link.placeOf(sessionId);
    const turns = this.link.output(sessionId, events, ends, tasks, answers, uptakes, retold);
    if (ends.length > 0 || tasks === 0) return { sessionId, turns, place };
    this.track(
      turns.then(
        () => undefined,
        () => undefined,
      ),
    );
    return null;
  }

  /**
   * Answers a turn's end once the records hold it, or at the bound without the turns it starts
   * (pli_809926fe). A miss is never silent (rule_71ba2fb3): its conversation is told
   * `work_turn_late` on the answer at the bound, once until an end is held within it again, and
   * every miss logs `work_turn_late` at the bound and `work_turn_late_settled` with how long the
   * records took. Both lines name the session's digest, the messages and calls its turn was of, and
   * the steps queued before the end, in all and by what each is for (`ahead_by`, pli_c9284e4b), so a
   * late end is traced from the log alone (pli_17bfc1cb). The end is still written in order however
   * late, and its names and the turns it starts follow then; one that cannot be written is shown as
   * `work_turn_unrecorded`.
   */
  answerEnd(
    { sessionId, turns, place }: NonNullable<WorkDue>,
    answer: (turns: readonly RoomDelivery[]) => void,
  ): void {
    const started = Date.now();
    const tasks = answerWithin(turns, TURN_END_WAIT_MS, (given, late) => {
      if (late) this.missed(sessionId, turns, place, started);
      else this.late.delete(sessionId);
      answer(given);
    });
    for (const task of tasks) this.track(task);
  }

  private missed(
    sessionId: string,
    turns: Promise<readonly RoomDelivery[]>,
    { given, ahead, aheadBy }: TurnPlace,
    started: number,
  ): void {
    const by = Object.entries(aheadBy).sort(([one], [other]) => inOneOrder(one, other));
    const steps = by.map(([step, count]) => `${step}:${count}`).join(",") || "none";
    const of = `session=${sha256(sessionId)} given=${given.join(",") || "none"} ahead=${ahead} ahead_by=${steps}`;
    this.handlers.report?.(`work_turn_late ${of} waited_ms=${TURN_END_WAIT_MS}`);
    if (!this.late.has(sessionId)) {
      this.late.add(sessionId);
      this.notices.add(sessionId, "work_turn_late", undefined);
    }
    const settled = (outcome: "given" | "rejected") =>
      this.handlers.report?.(
        `work_turn_late_settled ${of} took_ms=${Date.now() - started} outcome=${outcome}`,
      );
    this.track(
      turns.then(
        () => settled("given"),
        () => settled("rejected"),
      ),
    );
  }

  /** Of an agent's sessions in a conversation, the one whose turn was recorded last. */
  readonly lastWorked: LastWorked = async (...of) =>
    (await this.link?.records.lastWorked(...of)) ?? null;

  /** The agent whose words a delivered turn carries, from Lervo's own records only (pli_79b5ffe8). */
  readonly senders: DeliverySenders = {
    live: (deliveryId) => this.link?.records.senderOf(deliveryId) ?? null,
    readBack: async (texts) => (await this.link?.records.sentBy(texts)) ?? texts.map(() => null),
  };
}

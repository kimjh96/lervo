import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { Presence, Waiting } from "@lervo/ui";

import { useDrafts } from "../../../../ports";
import type { BackgroundLine } from "../../model/background-line";
import type { LineAgent } from "../../model/working-line";
import { sentImages } from "../../model/images";
import { outboxFor } from "../../model/outboxes";
import type { Carrier } from "../../model/reply-outbox";
import type { ReplyOutcome } from "../../model/reply-sending";
import { useStillOpens } from "../../model/opening";
import { NO_SESSION, shownSession } from "../../model/shown-session";
import type { ConversationSource } from "../../model/source";
import { useConversationStore } from "../../model/store";
import type { QueuedSince } from "../../model/turns";
import { Composer } from "../Composer/Composer";
import { Conversation } from "../Conversation/Conversation";
import { ConversationImagesProvider } from "../ConversationImagesProvider/ConversationImagesProvider";
import styles from "./ConversationPane.module.css";
import { linePause } from "../messages";
import { PaneFailure } from "../PaneFailure/PaneFailure";
import { QuestionDock } from "../QuestionDock/QuestionDock";
import { StatusLine } from "../StatusLine/StatusLine";
import {
  type AnswerQuestion,
  QuestionAnswers,
  useAnswerQuestion,
  useQuestions,
} from "../questions-context";
import { ToolLinesProvider } from "../ToolLinesProvider/ToolLinesProvider";
import { WholeMessages } from "../whole-messages";
import type { Mentionable } from "../../model/mentionables";
import type { RoomPause } from "../../model/room-pause";

/**
 * The conversation with its dock: the working line while the agent works, the card of the agents'
 * waiting questions, and the reply card.
 * Every conversation view renders through it, so a starting workspace and its session look the
 * same. A conversation with nothing to show yet says that it is opening, where it will appear.
 */
export function ConversationPane(props: {
  source: ConversationSource;
  /** The agents on the working line: those at work and those waiting on the owner. */
  line: readonly LineAgent[];
  /** Work the agents left running after their turns, shown quietly on the working line. */
  background?: BackgroundLine | null | undefined;
  /** The loop the agents stand stopped in until it resumes or the owner replies, while idle. */
  paused?: RoomPause | null | undefined;
  /** Where the reply card keeps its draft across reloads, when replies can be typed. */
  draftKey?: string | undefined;
  /** Shown in place of the reply card's placeholder while replies cannot be sent yet. */
  waiting?: string | undefined;
  /** Stops the agent's running turn, while it can be stopped. */
  onStop?: (() => Promise<void>) | undefined;
  /** Whether the whole of a message whose line carries its beginning only can be read. */
  readsMessages?: boolean | undefined;
  /** Shows the first items at once, when the view continues one already on screen. */
  continues: boolean;
  /** A Lervo notice under the first message, such as what the work started without. */
  notice?: ReactNode;
  /** Sends a reply; the source's own send when absent. */
  onSend?: Carrier["send"] | undefined;
  /** Asks what became of a reply on its way when the app ended; the source's own when absent. */
  onCheck?: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
  /** Whether the session host and the core carry images in a reply. */
  acceptsImages?: boolean | undefined;
  /** The agents the reply card's `@` offers (Lervo ADE rooms). */
  mentionables?: readonly Mentionable[] | undefined;
  /** The core's code when it could not route the conversation's last turn to its mentions. */
  unrouted?: string | null | undefined;
  /** Since when each agent's replies wait for its next step. */
  queuedSince?: QueuedSince | undefined;
  /** Answers an agent's question with choices; without it, the choices show as text. */
  onAnswer?: AnswerQuestion | undefined;
}) {
  const intl = useIntl();
  const { source } = props;
  const error = useConversationStore((store) => store.error);
  const opening = useStillOpens();
  // The view keeps state by item id, so it shows each session's items from nothing.
  const conversation = useShownSession(opening);
  // Opening before paint replaces the previous conversation's window before it can show.
  useLayoutEffect(() => {
    void source.open();
    return () => source.close();
  }, [source]);
  const readImage = useCallback(
    (imageId: string, lane: string) => source.readImage(imageId, lane),
    [source],
  );
  const readsMessages = props.readsMessages === true;
  const readMessage = useMemo(
    () => (readsMessages ? (messageId: string) => source.readMessage(messageId) : undefined),
    [source, readsMessages],
  );
  // Each message the person sends returns the view to the conversation's end, where it lands.
  const [sends, setSends] = useState(0);
  // Whether the reply card holds text: then its send, not the question card's, takes the accent.
  const [writing, setWriting] = useState(false);
  const send: Carrier["send"] =
    props.onSend ?? ((text, images, numbering) => source.send(text, sentImages(images), numbering));
  const ownCheck = useCallback((messageId: string) => source.checkMessage(messageId), [source]);
  const checkMessage = props.onCheck ?? ownCheck;
  const drafts = useDrafts();
  const { draftKey } = props;
  const outbox = useMemo(() => outboxFor(drafts, draftKey), [drafts, draftKey]);
  // The outbox outlives this view, and sends what waits in it as the view last knew how.
  useEffect(() => outbox.connect({ send, check: readsMessages ? checkMessage : undefined }));
  const line = props.line;
  // A turn is open while an agent on the line works; one waiting on the owner holds no turn.
  const working = line.some((agent) => !agent.needsYou);
  return (
    <div className={styles.pane}>
      {/* The wait's place covers the pane and centers it; Presence keeps its layers at the start
          of their own place, so the centering stays outside it. The conversation comes in the
          same place, so the words leave as it arrives instead of dwelling over its messages. The
          pane holds that space (`held`): nothing stands beside the wait to slide, and a place that
          closed had WebKit draw the whole window again in each frame (conversation-scroll.md,
          "What an opening conversation draws"). */}
      <div className={styles.opening}>
        <Presence dwell={false} held>
          {opening ? (
            <Waiting label={intl.formatMessage({ id: "conversation.opening" })} held />
          ) : null}
        </Presence>
      </div>
      {/* The failure floats over the conversation's top, out of its flow: an open that fails
          again while the conversation shows must not move the scroller, and with it every row the
          person reads, as the failure arrives or leaves (rule_d49652619312c52a5e7b7958). */}
      <div className={styles.failure}>
        <PaneFailure error={error} className={styles.failureCard} />
      </div>
      <QuestionAnswers value={props.onAnswer}>
        <ToolLinesProvider conversation={source}>
          <ConversationImagesProvider read={readImage}>
            <WholeMessages value={readMessage}>
              <Conversation
                // What the view keeps by item id names a session's items, so another session's
                // items start a view of their own. They replace the rows in one frame, as before
                // this key: reopened content shows without motion (ADE motion).
                // eslint-disable-next-line lervo-ade-motion/declared-motion
                key={conversation}
                opening={opening}
                onLoadEarlier={() => void source.loadEarlier()}
                onRetryEarlier={() => void source.retryEarlier()}
                onLoadLater={() => void source.loadLater()}
                onLiveEnd={(live) => source.readerAtLiveEnd(live)}
                onJumpToLatest={() => source.showLatest()}
                continues={props.continues === true || conversation !== NO_SESSION.key}
                lead={props.notice}
                queuedSince={props.queuedSince}
                outbox={outbox}
                sends={sends}
                dock={(live) => (
                  <>
                    <WorkingRow
                      line={line}
                      background={props.background ?? null}
                      paused={working ? null : (props.paused ?? null)}
                      live={live}
                    />
                    <QuestionDock replyWriting={writing} />
                    <Composer
                      draftKey={props.draftKey}
                      outbox={outbox}
                      onSent={() => setSends((count) => count + 1)}
                      acceptsImages={props.acceptsImages}
                      mentionables={props.mentionables}
                      unrouted={props.unrouted}
                      onWriting={setWriting}
                      onStop={props.onStop}
                      waiting={props.waiting}
                    />
                  </>
                )}
              />
            </WholeMessages>
          </ConversationImagesProvider>
        </ToolLinesProvider>
      </QuestionAnswers>
    </div>
  );
}

/**
 * The status line's row above the reply card. It keeps its row, so the conversation never moves
 * as work starts or ends; away from the live end it fades out and leaves the focus order. While
 * nothing else is on the line, it says the loop the agents stand stopped in.
 */
function WorkingRow(props: {
  line: readonly LineAgent[];
  background: BackgroundLine | null;
  /** The loop the agents stand stopped in, shown while no work runs. */
  paused: RoomPause | null;
  live: boolean;
}) {
  const intl = useIntl();
  // The agents whose questions wait in the card above the reply card are named by its tabs, so the
  // line leaves them out while the card shows.
  const { threads, askerOf } = useQuestions();
  const asking =
    useAnswerQuestion() === undefined
      ? []
      : threads.waiting.map((question) => askerOf(question.itemId) ?? "");
  const line = props.line.filter((agent) => !(agent.needsYou && asking.includes(agent.agentId)));
  return (
    <div className={styles.working} data-working-line="" inert={!props.live}>
      <StatusLine
        agents={line}
        background={props.background}
        pause={props.paused === null ? null : linePause(intl, props.paused)}
      />
    </div>
  );
}

/**
 * The key of the conversation the window shows (`shownSession`), as each window lands. One that
 * still opens shows no session's rows yet, so its view starts with all of them.
 */
function useShownSession(opening: boolean): number {
  const sessionId = useConversationStore((store) => (opening ? null : store.sessionId));
  const [shown, setShown] = useState(NO_SESSION);
  const next = shownSession(shown, sessionId);
  if (next !== shown) setShown(next);
  return next.key;
}

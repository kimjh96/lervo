import type { TurnSummary } from "@lervo/session-host-contract";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";

import type { PreparedImage } from "../../../ports";
import { InlineAlert } from "../../../ui/InlineAlert";
import { Waiting } from "../../../ui/Waiting";
import type { BackgroundLine } from "../model/background-line";
import { type LineAgent, lineShapeOf } from "../model/working-line";
import { WorkingAgents } from "./WorkingAgents";
import { Presence } from "../../../ui/Presence";
import { sentImages } from "../model/images";
import type { MessageNumbering, ReplyOutcome } from "../model/reply-sending";
import type { ConversationSource } from "../model/source";
import { useConversationStore } from "../model/store";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { ConversationImagesProvider } from "./ConversationImages";
import styles from "./ConversationPane.module.css";
import { OpenFailure } from "./OpenFailure";
import { QuestionDock } from "./QuestionCard";
import {
  type AnswerQuestion,
  QuestionAnswers,
  useAnswerQuestion,
  useQuestions,
} from "./questions-context";
import { ToolLinesProvider } from "./ToolLinesProvider";
import { TurnSummariesProvider, type TurnWindow } from "./TurnSummariesProvider";
import { WholeMessages } from "./whole-messages";
import type { Mentionable } from "../model/mentionables";
import type { RoomPause } from "../model/room-pause";

/** The working line of a stopped loop; a core from before loops names no one to decide. */
const pausedMessage = (pause: RoomPause): MessageDescriptor =>
  pause.decider === null ? { id: "conversation.paused" } : { id: "conversation.pausedLoop" };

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
  onSend?:
    | ((
        text: string,
        images: readonly PreparedImage[],
        numbering?: MessageNumbering,
      ) => Promise<void>)
    | undefined;
  /** Asks what became of a reply the card held when the app ended; the source's own when absent. */
  onCheck?: ((messageId: string) => Promise<ReplyOutcome>) | undefined;
  /** Whether the session host and the core carry images in a reply. */
  acceptsImages?: boolean | undefined;
  /** The agents the reply card's `@` offers (Lervo ADE rooms). */
  mentionables?: readonly Mentionable[] | undefined;
  /** When a reply was sent while the agent worked, so it waits for the agent's next step. */
  queuedSince?: number | null | undefined;
  /** Asks the core what it recorded about a turn; without it, no turn summary shows. */
  summarize?: ((window: TurnWindow) => Promise<TurnSummary | null>) | undefined;
  /** Answers an agent's question with choices; without it, the choices show as text. */
  onAnswer?: AnswerQuestion | undefined;
}) {
  const intl = useIntl();
  const { source } = props;
  const error = useConversationStore((store) => store.error);
  const errorProcess = useConversationStore((store) => store.errorProcess);
  const opening = useConversationStore(
    (store) => store.sessionId === null && store.window.items.length === 0 && store.error === null,
  );
  // Opening before paint replaces the previous conversation's window before it can show.
  useLayoutEffect(() => {
    void source.open();
    return () => source.close();
  }, [source]);
  const readImage = useCallback((imageId: string) => source.readImage(imageId), [source]);
  const readsMessages = props.readsMessages === true;
  const readMessage = useMemo(
    () => (readsMessages ? (messageId: string) => source.readMessage(messageId) : undefined),
    [source, readsMessages],
  );
  // Each message the person sends returns the view to the conversation's end, where it lands.
  const [sends, setSends] = useState(0);
  // Whether the reply card holds text: then its send, not the question card's, takes the accent.
  const [writing, setWriting] = useState(false);
  const send =
    props.onSend ?? ((text, images, numbering) => source.send(text, sentImages(images), numbering));
  const ownCheck = useCallback((messageId: string) => source.checkMessage(messageId), [source]);
  const checkMessage = props.onCheck ?? ownCheck;
  const line = props.line;
  // A turn is open while an agent on the line works; one waiting on the owner holds no turn.
  const working = line.some((agent) => !agent.needsYou);
  return (
    <div className={styles.pane}>
      {/* The wait's place covers the pane and centers it; Presence keeps its layers at the start
          of their own place, so the centering stays outside it. */}
      <div className={styles.opening}>
        <Presence>
          {opening ? (
            <Waiting label={intl.formatMessage({ id: "conversation.opening" })} justify="center" />
          ) : null}
        </Presence>
      </div>
      <Presence dwell={false} className={styles.error}>
        {error === null ? null : (
          <InlineAlert size="meta">
            <OpenFailure code={error} process={errorProcess} />
          </InlineAlert>
        )}
      </Presence>
      <QuestionAnswers answer={props.onAnswer}>
        <TurnSummariesProvider conversation={source} summarize={props.summarize}>
          <ToolLinesProvider conversation={source}>
            <ConversationImagesProvider read={readImage}>
              <WholeMessages read={readMessage}>
                <Conversation
                  onLoadEarlier={() => void source.loadEarlier()}
                  onLoadLater={() => void source.loadLater()}
                  onJumpToLatest={() => void source.showLatest()}
                  continues={props.continues}
                  lead={props.notice}
                  turnOpen={working}
                  queuedSince={props.queuedSince ?? null}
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
                        onCheck={readsMessages ? checkMessage : undefined}
                        onSend={(text, images, numbering) => {
                          const sent = send(text, images, numbering);
                          setSends((count) => count + 1);
                          return sent;
                        }}
                        acceptsImages={props.acceptsImages}
                        mentionables={props.mentionables}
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
        </TurnSummariesProvider>
      </QuestionAnswers>
    </div>
  );
}

/**
 * The working line's row above the reply card. It keeps its row, so the conversation never moves
 * as work starts or ends; away from the live end it fades out and leaves the focus order. The
 * paused line takes its row while no work runs, and the two crossfade in place.
 */
function WorkingRow(props: {
  line: readonly LineAgent[];
  background: BackgroundLine | null;
  /** The loop the agents stand stopped in, shown while no work runs. */
  paused: RoomPause | null;
  live: boolean;
}) {
  const { background, paused } = props;
  // The agents whose questions wait in the card above the reply card are named by its tabs, so the
  // line leaves them out while the card shows.
  const { threads, askerOf } = useQuestions();
  const asking =
    useAnswerQuestion() === undefined
      ? []
      : threads.waiting.map((question) => askerOf(question.itemId) ?? "");
  const line = props.line.filter((agent) => !(agent.needsYou && asking.includes(agent.agentId)));
  const shape = lineShapeOf(line, background !== null);
  // While no agent is on the line, the pause shows before the work left in the background.
  const lineShown = shape !== null && (line.length > 0 || paused === null);
  return (
    <div className={styles.working} data-working-line="" inert={!props.live}>
      <Presence contentKey={paused === null ? "working" : "paused"}>
        {lineShown && shape !== null ? (
          <WorkingAgents shape={shape} agents={line} background={background} />
        ) : paused === null ? null : (
          <p className={styles.paused} role="status">
            <FormattedMessage {...pausedMessage(paused)} values={{ decider: paused.decider }} />
          </p>
        )}
      </Presence>
    </div>
  );
}

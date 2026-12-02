import type { TurnSummary } from "@lervo/session-host-contract";
import { type ReactNode, useCallback, useLayoutEffect, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import type { PreparedImage } from "../../../ports";
import { InlineAlert } from "../../../ui/InlineAlert";
import { Waiting } from "../../../ui/Waiting";
import type { BackgroundLine } from "../model/background-line";
import { type LineAgent, lineShapes } from "../model/working-line";
import { BackgroundWork } from "./BackgroundWork";
import { WorkingAgents } from "./WorkingAgents";
import { Presence } from "../../../ui/Presence";
import { sentImages } from "../model/images";
import type { ConversationSource } from "../model/source";
import { useConversationStore } from "../model/store";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { ConversationImagesProvider } from "./ConversationImages";
import styles from "./ConversationPane.module.css";
import { OpenFailure } from "./OpenFailure";
import { type AnswerQuestion, QuestionAnswers } from "./questions-context";
import { ToolLinesProvider } from "./ToolLinesProvider";
import { TurnSummariesProvider, type TurnWindow } from "./TurnSummariesProvider";
import type { Mentionable } from "../model/mentionables";
import type { RoomPause } from "../model/room-pause";

/**
 * The conversation with its dock: the working line while the agent works, and the reply card.
 * Every conversation view renders through it, so a starting workspace and its session look the
 * same. A conversation with nothing to show yet says that it is opening, where it will appear.
 */
export function ConversationPane(props: {
  source: ConversationSource;
  /** The agents on the working line: those at work and those waiting on the owner. */
  line: readonly LineAgent[];
  /** Work the agents left running after their turns, shown quietly on the working line. */
  background?: BackgroundLine | null | undefined;
  /** The exchange budget the agents wait at until the owner replies, while no work runs. */
  paused?: RoomPause | null | undefined;
  /** Where the reply card keeps its draft across reloads, when replies can be typed. */
  draftKey?: string | undefined;
  /** Shown in place of the reply card's placeholder while replies cannot be sent yet. */
  waiting?: string | undefined;
  /** Stops the agent's running turn, while it can be stopped. */
  onStop?: (() => Promise<void>) | undefined;
  /** Shows the first items at once, when the view continues one already on screen. */
  continues: boolean;
  /** A Lervo notice under the first message, such as what the work started without. */
  notice?: ReactNode;
  /** Sends a reply; the source's own send when absent. */
  onSend?: ((text: string, images: readonly PreparedImage[]) => Promise<void>) | undefined;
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
  // Each message the person sends returns the view to the conversation's end, where it lands.
  const [sends, setSends] = useState(0);
  const send = props.onSend ?? ((text, images) => source.send(text, sentImages(images)));
  const line = props.line;
  // A turn is open while an agent on the line works; one waiting on the owner holds no turn.
  const working = line.some((agent) => !agent.needsYou);
  const shapes = lineShapes(line);
  const shownPause = working ? null : (props.paused ?? null);
  const background = props.background ?? null;
  const lineShown = shapes.length > 0 || (background !== null && shownPause === null);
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
      <Presence className={styles.error}>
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
              <Conversation
                onLoadEarlier={() => void source.loadEarlier()}
                onLoadLater={() => void source.loadLater()}
                onJumpToLatest={() => void source.showLatest()}
                continues={props.continues}
                lead={props.notice}
                turnOpen={working}
                queuedSince={props.queuedSince ?? null}
                sends={sends}
                dock={
                  <>
                    {/* The working line keeps its row, so the conversation never moves as work starts
                or ends. */}
                    <div className={styles.working} data-working-line="">
                      {/* The paused line takes the working line's row while no work runs, and
                          the two crossfade in place. */}
                      <Presence contentKey={shownPause === null ? "working" : "paused"}>
                        {lineShown ? (
                          <WorkingAgents
                            shapes={shapes}
                            agents={line}
                            trailing={
                              <Presence as="span">
                                {background === null ? null : (
                                  <BackgroundWork
                                    line={background}
                                    afterTurns={shapes.length > 0}
                                  />
                                )}
                              </Presence>
                            }
                          />
                        ) : shownPause === null ? null : (
                          <p className={styles.paused} role="status">
                            <FormattedMessage
                              id="conversation.paused"
                              values={{ limit: shownPause.limit }}
                            />
                          </p>
                        )}
                      </Presence>
                    </div>
                    <Composer
                      draftKey={props.draftKey}
                      onSend={(text, images) => {
                        const sent = send(text, images);
                        setSends((count) => count + 1);
                        return sent;
                      }}
                      acceptsImages={props.acceptsImages}
                      mentionables={props.mentionables}
                      onStop={props.onStop}
                      waiting={props.waiting}
                    />
                  </>
                }
              />
            </ConversationImagesProvider>
          </ToolLinesProvider>
        </TurnSummariesProvider>
      </QuestionAnswers>
    </div>
  );
}

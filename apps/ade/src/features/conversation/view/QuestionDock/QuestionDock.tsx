import { type KeyboardEvent, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Button, CheckIcon, Chip, FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { failureCode } from "../../../../ports";
import { AgentMark, useAgentStore } from "../../../agents";
import type { ChoiceQuestion } from "../../model/question-fates";
import { answerOf, answersOf, type Draft, EMPTY_DRAFT, EMPTY_PICK } from "../../model/questions";
import { AgentLine } from "../AgentLine/AgentLine";
import type { InlineMark } from "../markdown";
import { QuestionText } from "../QuestionText/QuestionText";
import { QuestionOptions } from "../QuestionOptions/QuestionOptions";
import styles from "./QuestionDock.module.css";
import { useArmed, useAskedFocus, useStepFocus } from "./question-card-focus";
import { AskedAgo } from "../AskedAgo/AskedAgo";
import { useAnswerQuestion, useQuestions } from "../questions-context";

/** A question's header in its step is plain: it shows none of the agent's marks. */
const HEADER_MARKS: readonly InlineMark[] = [];

const text = (words: string) => <QuestionText text={words} />;

/** The agent that asked a waiting question, as its tab names it. */
function useAsker(itemId: string) {
  const askerId = useQuestions().askerOf(itemId);
  return useAgentStore((store) => store.agents.find((agent) => agent.agentId === askerId));
}

/** One asker's tab: its mark, its name, and how many questions it asks. */
function AskerTab(props: { question: ChoiceQuestion; current: boolean; onShow: () => void }) {
  const agent = useAsker(props.question.itemId);
  return (
    <Chip
      size="md"
      role="tab"
      selected={props.current}
      leadingMark={agent !== undefined}
      tabIndex={props.current ? 0 : -1}
      onClick={props.onShow}
      onKeyDown={moveTab}
    >
      {/* motion: Fixed parts */}
      {agent === undefined ? null : <AgentMark agent={agent} size="sm" />}
      <span>{agent?.displayName ?? <FormattedMessage id="conversation.question.agent" />}</span>
      <span className={styles.count}>{props.question.choices.questions.length}</span>
    </Chip>
  );
}

/** Moves between the askers' tabs with the arrow keys, as a tab list does. */
function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const list = event.currentTarget.parentElement;
  if (step === 0 || list === null) return;
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === document.activeElement);
  const next = tabs[(at + step + tabs.length) % tabs.length];
  if (next === undefined) return;
  event.preventDefault();
  // Showing its agent's questions puts the focus on the arriving tab (`Card`).
  next.click();
}

/**
 * Where the owner is among one agent's questions: each question's header, the shown one on a
 * quiet fill and each answered one with a check. Pressing one shows it.
 */
function Steps(props: {
  question: ChoiceQuestion;
  draft: Draft;
  busy: boolean;
  onDraft: (draft: Draft) => void;
}) {
  const { questions } = props.question.choices;
  const { step } = props.draft;
  return (
    <div className={styles.steps}>
      {questions.map((each, index) => {
        const done =
          index !== step && answerOf(each, props.draft.picks.get(index) ?? EMPTY_PICK) !== null;
        return (
          <Chip
            // A question has no identity beyond its place in one immutable item.
            key={index}
            size="sm"
            current={index === step}
            done={done}
            disabled={props.busy}
            onClick={() => props.onDraft({ ...props.draft, step: index })}
          >
            {/* motion: Fixed parts */}
            {done ? <CheckIcon size="sm" /> : null}
            {each.header === "" ? (
              String(index + 1)
            ) : (
              <AgentLine text={each.header} marks={HEADER_MARKS} />
            )}
          </Chip>
        );
      })}
    </div>
  );
}

/** The question the card shows: its text and its options. */
function Step(props: {
  question: ChoiceQuestion;
  draft: Draft;
  sending: boolean;
  onDraft: (draft: Draft) => void;
  onEnter: () => void;
}) {
  const id = useId();
  const { questions } = props.question.choices;
  const { step } = props.draft;
  const question = questions[step];
  if (question === undefined) return null;
  const pick = props.draft.picks.get(step) ?? EMPTY_PICK;
  return (
    <div className={styles.step}>
      <div id={id} className={styles.asked}>
        {text(question.question)}
      </div>
      <QuestionOptions
        question={question}
        namedBy={id}
        pick={pick}
        sending={props.sending}
        onPick={(next) => {
          const picks = new Map(props.draft.picks);
          picks.set(step, next);
          props.onDraft({ ...props.draft, picks });
        }}
        onEnter={props.onEnter}
      />
    </div>
  );
}

/** One agent's waiting questions in the card, and what the owner chose for them. */
interface CardProps {
  question: ChoiceQuestion;
  waiting: readonly ChoiceQuestion[];
  draft: Draft;
  /** Its answers went out, so it takes nothing more until the session shows them. */
  sent: boolean;
  /** The reply card holds text, whose send then takes the accent: one accent at a time. */
  replyWriting: boolean;
  onDraft: (draft: Draft) => void;
  onShow: (itemId: string) => void;
  onSent: (itemId: string) => void;
}

/**
 * What the card shows of one agent's questions: the askers' tabs, the shown question, and its
 * actions. Another agent's questions replace it as a whole, crossfading in place, so in every
 * frame a tab stands over its own agent's question; the old one takes no press while it fades.
 */
function CardBody(props: CardProps) {
  const intl = useIntl();
  const { question, draft } = props;
  const answer = useAnswerQuestion();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ itemId: string; code: string } | null>(null);
  const { questions } = question.choices;
  const last = draft.step === questions.length - 1;
  const current = questions[draft.step];
  const answered =
    current !== undefined && answerOf(current, draft.picks.get(draft.step) ?? EMPTY_PICK) !== null;
  const complete = answersOf(question.choices, draft) !== null;
  const shownFailure = failure?.itemId === question.itemId ? failure.code : null;
  const armed = useArmed(`${question.itemId}:${draft.step}`);
  const body = useRef<HTMLDivElement>(null);
  const keepFocus = useStepFocus(body, draft.step);
  const busy = sending || props.sent;
  const send = async () => {
    const answers = answersOf(question.choices, draft);
    if (answers === null || answer === undefined) return;
    setSending(true);
    setFailure(null);
    try {
      await answer(question.itemId, question.choices.requestId, answers);
      props.onSent(question.itemId);
    } catch (error) {
      setFailure({ itemId: question.itemId, code: failureCode(error) });
    } finally {
      setSending(false);
    }
  };
  const forward = () => {
    if (!answered || busy || !armed) return;
    if (last) void send();
    else props.onDraft({ ...draft, step: draft.step + 1 });
  };
  return (
    <div ref={body}>
      <div className={styles.top}>
        <div
          role="tablist"
          aria-label={intl.formatMessage({ id: "conversation.question.askers" })}
          className={styles.askers}
        >
          {props.waiting.map((each) => (
            <AskerTab
              key={each.itemId}
              question={each}
              current={each.itemId === question.itemId}
              onShow={() => props.onShow(each.itemId)}
            />
          ))}
        </div>
        {/* motion: Fixed parts */}
        {questions.length > 1 ? (
          <Steps question={question} draft={draft} busy={busy} onDraft={props.onDraft} />
        ) : null}
      </div>
      {/* One agent's next question crossfades in place. */}
      {/* motion: Changing in place */}
      <Presence dwell={false} contentKey={String(draft.step)} enterOnMount={false}>
        <Step
          question={question}
          draft={draft}
          sending={busy}
          onDraft={props.onDraft}
          onEnter={() => {
            // The field leaves with its question, so the focus goes to the next one's options.
            if (!last && answered && !busy && armed) keepFocus();
            forward();
          }}
        />
      </Presence>
      <div className={styles.foot}>
        <span className={styles.age}>
          <AskedAgo at={question.createdAtMs} />
        </span>
        {/* "Back" stands beside the action and only once there is a question to go back to, so
            nothing else moves when it comes (Mira, pli_8d4a1b6b; craft rules, 13). */}
        <Presence dwell={false} as="span" justify="end">
          {draft.step === 0 ? null : (
            <Button
              variant="quiet"
              row
              disabled={busy}
              onClick={(event) => {
                // Back leaves at the first question; the focus it held goes to that question's
                // options instead of the page (Orin, pli_5164fc3d).
                if (
                  draft.step === 1 &&
                  (event.detail === 0 || event.currentTarget === document.activeElement)
                )
                  keepFocus();
                props.onDraft({ ...draft, step: draft.step - 1 });
              }}
            >
              <FormattedMessage id="conversation.question.back" />
            </Button>
          )}
        </Presence>
        {/* The accent is for the one action that sends now, as the reply card's send is; until
            then, and while the reply card holds text whose send takes the accent, the action sits
            on the quiet fill and still acts (Mira, composer mockup v5). */}
        <Button
          variant={last && complete && !props.replyWriting ? "primary" : "secondary"}
          row
          disabled={busy || !armed || (last ? !complete : !answered)}
          onClick={forward}
        >
          {/* motion: Changing in place */}
          <Presence
            dwell={false}
            as="span"
            contentKey={last ? "send" : "next"}
            enterOnMount={false}
          >
            {!last ? (
              <FormattedMessage id="conversation.question.next" />
            ) : questions.length === 1 ? (
              <FormattedMessage id="conversation.question.sendOne" />
            ) : (
              <FormattedMessage id="conversation.question.send" />
            )}
          </Presence>
        </Button>
      </div>
      <Presence dwell={false}>
        {shownFailure === null ? null : (
          <InlineAlert size="meta" className={styles.failure}>
            {/* motion: Inline errors */}
            {shownFailure === "question_not_open" ? (
              <FormattedMessage id="conversation.question.closed" />
            ) : (
              <FormattedMessage id="conversation.question.failed" values={{ code: shownFailure }} />
            )}
          </InlineAlert>
        )}
      </Presence>
    </div>
  );
}

/**
 * The card that holds the agents' waiting questions above the reply card (Lervo ADE sessions,
 * "Questions"; approved mockup "B", pli_bfbc69c6). One question shows at a time. A tab names each
 * agent that asks, with how many questions it asks, and "Asked 2 hours ago" says how long its
 * questions have waited. "Back" and "Next" move between one agent's questions, and only the last
 * one's "Send answers" sends them, all at once, so nothing goes out per question. The reply card
 * stays under it, so the owner can answer in their own words or speak to anyone instead. The card
 * is glass that stays while what it shows changes.
 */
function Card(props: CardProps) {
  const intl = useIntl();
  const asker = useAsker(props.question.itemId);
  const section = useRef<HTMLElement>(null);
  useAskedFocus(section);
  return (
    <FloatingCard
      ref={section}
      className={styles.card}
      aria-label={
        asker === undefined
          ? intl.formatMessage({ id: "conversation.question.cardAgent" })
          : intl.formatMessage({ id: "conversation.question.card" }, { name: asker.displayName })
      }
    >
      {/* motion: Changing in place */}
      <Presence contentKey={props.question.itemId} enterOnMount={false}>
        <CardBody {...props} />
      </Presence>
    </FloatingCard>
  );
}

/**
 * The place above the reply card that holds the waiting questions' card. The card floats on glass
 * over the conversation, as the reply card does: it rises from its bottom edge as its glass rises
 * from nothing, and leaves by its glass, the same motion played forward (ADE motion, principle 13). What the owner chose for each
 * question stays while they move between askers, until its question no longer waits.
 */
export function QuestionDock(props: {
  /** The reply card holds text, so its send takes the accent and the card's action stays quiet. */
  replyWriting?: boolean | undefined;
}) {
  const { threads, shown, show } = useQuestions();
  const answer = useAnswerQuestion();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const { waiting } = threads;
  const question = waiting.find((each) => each.itemId === shown) ?? null;
  return (
    <Presence arrival="rise" className={styles.place}>
      {answer === undefined || question === null ? null : (
        <Card
          question={question}
          waiting={waiting}
          draft={drafts.get(question.itemId) ?? EMPTY_DRAFT}
          sent={sent.has(question.itemId)}
          replyWriting={props.replyWriting === true}
          onSent={(itemId) => setSent((all) => new Set(all).add(itemId))}
          onDraft={(draft) =>
            // A question that no longer waits forgets what was chosen for it.
            setDrafts((all) =>
              new Map(
                [...all].filter(([itemId]) => waiting.some((each) => each.itemId === itemId)),
              ).set(question.itemId, draft),
            )
          }
          onShow={(itemId) => show(itemId, "tab")}
        />
      )}
    </Presence>
  );
}

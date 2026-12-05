import { type KeyboardEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { failureCode } from "../../../ports";
import { CheckIcon } from "../../../ui/icons";
import { InlineAlert } from "../../../ui/InlineAlert";
import { Presence } from "../../../ui/Presence";
import { enteringMs, leavingMs } from "../../../ui/reduced-motion";
import { AgentMark, useAgentStore } from "../../agents";
import type { ChoiceQuestion } from "../model/question-fates";
import { answerOf, answersOf, type Draft, EMPTY_DRAFT, EMPTY_PICK } from "../model/questions";
import { QuestionText } from "./agent-text";
import { HEADER_MARKS, line, Options } from "./QuestionOptions";
import styles from "./QuestionCard.module.css";
import { AskedAgo } from "./question-time";
import { useAnswerQuestion, useQuestions } from "./questions-context";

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
    <button
      type="button"
      role="tab"
      aria-selected={props.current}
      tabIndex={props.current ? 0 : -1}
      className={styles.asker}
      onClick={props.onShow}
      onKeyDown={moveTab}
    >
      {/* motion: Fixed parts */}
      {agent === undefined ? null : <AgentMark agent={agent} size="sm" />}
      <span>{agent?.displayName ?? <FormattedMessage id="conversation.question.agent" />}</span>
      <span className={styles.count}>{props.question.choices.questions.length}</span>
    </button>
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
          <button
            // A question has no identity beyond its place in one immutable item.
            key={index}
            type="button"
            className={styles.stepName}
            aria-current={index === step ? "step" : undefined}
            data-done={done ? "" : undefined}
            disabled={props.busy}
            onClick={() => props.onDraft({ ...props.draft, step: index })}
          >
            {/* motion: Fixed parts */}
            {done ? <CheckIcon size="sm" /> : null}
            {each.header === "" ? String(index + 1) : line(each.header, HEADER_MARKS)}
          </button>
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
      <Options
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

/**
 * Moves the focus each time the owner asks to see a question: to its options, or to its tab. Only
 * an ask made while the card shows moves it, so a card that arrives never takes the focus from the
 * reply card's field; and it lands on what arrives, never on the agent's questions that fade out,
 * which take no focus (Orin, pli_18e385d1).
 */
function useAskedFocus(card: RefObject<HTMLElement | null>): void {
  const { focus } = useQuestions();
  const handled = useRef(focus.seq);
  useEffect(() => {
    if (focus.seq === handled.current) return;
    handled.current = focus.seq;
    const selector =
      focus.to === "tab" ? '[role="tab"][aria-selected="true"]' : '[data-option][tabindex="0"]';
    const target = [...(card.current?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
      (element) => element.closest("[data-leaving]") === null,
    );
    target?.focus();
  }, [card, focus]);
}

/**
 * Keeps the focus in the card when what holds it leaves with the shown question, such as "Back" at
 * the first question or the own-words field: once the step changes, the arriving question's options
 * take it. A step change nobody asked this for moves no focus. Returns the ask.
 */
function useStepFocus(card: RefObject<HTMLElement | null>, step: number): () => void {
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    asked.current = false;
    const target = [
      ...(card.current?.querySelectorAll<HTMLElement>('[data-option][tabindex="0"]') ?? []),
    ].find((element) => element.closest("[data-leaving]") === null);
    target?.focus();
  }, [card, step]);
  return () => {
    asked.current = true;
  };
}

/**
 * Whether the question `key` names has fully arrived, so its action can act: a question that
 * arrives in place of another takes the old one's half leave and its own enter to show. Until
 * then a press could act on what the owner has not read yet.
 */
function useArmed(key: string): boolean {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(key), leavingMs() / 2 + enteringMs());
    return () => clearTimeout(timer);
  }, [key]);
  return armed === key;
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
      <Presence contentKey={String(draft.step)} enterOnMount={false}>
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
        <Presence as="span" justify="end">
          {draft.step === 0 ? null : (
            <button
              type="button"
              className={styles.quiet}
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
            </button>
          )}
        </Presence>
        {/* The accent is for the one action that sends now, as the reply card's send is; until
            then, and while the reply card holds text whose send takes the accent, the action sits
            on the quiet fill and still acts (Mira, composer mockup v5). */}
        <button
          type="button"
          className={styles.action}
          data-sends={last && complete && !props.replyWriting ? "" : undefined}
          disabled={busy || !armed || (last ? !complete : !answered)}
          onClick={forward}
        >
          {/* motion: Changing in place */}
          <Presence as="span" contentKey={last ? "send" : "next"} enterOnMount={false}>
            {!last ? (
              <FormattedMessage id="conversation.question.next" />
            ) : questions.length === 1 ? (
              <FormattedMessage id="conversation.question.sendOne" />
            ) : (
              <FormattedMessage id="conversation.question.send" />
            )}
          </Presence>
        </button>
      </div>
      <Presence>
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
    <section
      ref={section}
      className={styles.card}
      // Glass, which a view never fades as a whole (ADE motion, "Changing views").
      data-glass=""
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
    </section>
  );
}

/**
 * The place above the reply card that holds the waiting questions' card. The card floats on glass
 * over the conversation, as the reply card does: it rises from its bottom edge with its glass from
 * the first frame and leaves by its glass (ADE motion, principle 13). What the owner chose for each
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

import { useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Button, InlineAlert, Presence } from "@lervo/ui";

import { failureCode } from "../../../../ports";
import type { ChoiceQuestion } from "../../model/question-fates";
import { answerOf, answersOf, type Draft, EMPTY_PICK } from "../../model/questions";
import styles from "./QuestionCardBody.module.css";
import { useArmed, useStepFocus } from "../question-card-focus";
import { AskedAgo } from "../AskedAgo/AskedAgo";
import { useAnswerQuestion } from "../questions-context";
import { AskerTab } from "../AskerTab/AskerTab";
import { QuestionSteps } from "../QuestionSteps/QuestionSteps";
import { QuestionStep } from "../QuestionStep/QuestionStep";

/** One agent's waiting questions in the card, and what the owner chose for them. */
export interface QuestionCardProps {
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
export function QuestionCardBody(props: QuestionCardProps) {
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
          <QuestionSteps question={question} draft={draft} busy={busy} onDraft={props.onDraft} />
        ) : null}
      </div>
      {/* One agent's next question crossfades in place. */}
      {/* motion: Changing in place */}
      <Presence dwell={false} contentKey={String(draft.step)} enterOnMount={false}>
        <QuestionStep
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

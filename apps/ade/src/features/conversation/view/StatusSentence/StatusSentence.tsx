import { useIntl } from "react-intl";
import { Text } from "@lervo/ui";

import type { SentencePart } from "../../model/line-content";
import { ClauseWords } from "../ClauseWords";
import styles from "../status-sentence.module.css";

/** One form of the sentence laid out still, for measuring which form fits. */
export function StatusSentence(props: { form: readonly SentencePart[] }) {
  const intl = useIntl();
  return (
    <span className={styles.sentence}>
      {props.form.map((part, at) => (
        <span key={part.key}>
          {/* motion: Fixed parts */}
          {at === 0 ? null : (
            <span className={styles.comma}>
              <Text tone="tertiary">{intl.formatMessage({ id: "conversation.status.comma" })}</Text>
            </span>
          )}
          <ClauseWords kind={part.kind} still>
            {part.text}
          </ClauseWords>
        </span>
      ))}
    </span>
  );
}

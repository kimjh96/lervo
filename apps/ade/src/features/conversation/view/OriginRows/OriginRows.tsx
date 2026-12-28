import { FormattedMessage } from "react-intl";
import { TextButton } from "@lervo/ui";
import styles from "./OriginRows.module.css";

/**
 * The popover's words: the conversation, which its title opens, where the message ran, and when it
 * was sent.
 */
export function OriginRows(props: {
  title: string | null;
  shownTitle: string;
  place: string;
  when: string;
  open: () => void;
}) {
  return (
    <dl className={styles.rows}>
      <dt>
        <FormattedMessage id="conversation.origin.conversation" />
      </dt>
      <dd>
        {/* motion: Fixed parts */}
        {props.title === null ? (
          props.shownTitle
        ) : (
          <TextButton tone="link" onClick={props.open}>
            {props.title}
          </TextButton>
        )}
      </dd>
      <dt>
        <FormattedMessage id="conversation.origin.ranOn" />
      </dt>
      <dd>{props.place}</dd>
      <dt>
        <FormattedMessage id="conversation.origin.sent" />
      </dt>
      <dd>{props.when}</dd>
    </dl>
  );
}

import { type ReactNode, useState } from "react";
import { FormattedMessage } from "react-intl";
import { Disclosure, DisclosureCaret, LineButton } from "@lervo/ui";

import styles from "./FailureLine.module.css";

/** A failed command's line: the sentence for the person, and the code it opens to. */
export interface CommandFailure {
  readonly id: string;
  readonly code: string;
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  /** What its sentence says, such as a count or names. */
  readonly values?: Readonly<Record<string, string | number>>;
  /** Tells this failure from an earlier one of the same command, so its line starts closed. */
  readonly key: string;
}

/**
 * A command that failed, in a sentence written for the person, which opens to its code and
 * parameters under it, so a core failure stays visible without a code in the sentence (ADE
 * convention, "Core failures stay visible"; Mira's words.md). It is read out once, as an inline failure is.
 */
export function FailureLine(props: {
  failure: CommandFailure;
  /** What the person can do about it, beside the sentence. */
  actions?: ReactNode;
}) {
  const { failure } = props;
  const [opened, setOpened] = useState(false);
  const parameters = Object.entries(failure.parameters).map(([name, value]) => ` ${name}=${value}`);
  return (
    <div className={styles.failure} role="alert">
      <Disclosure
        open={opened}
        line={
          <div className={styles.line}>
            <div className={styles.press}>
              <LineButton
                room="hover"
                width="content"
                expanded={opened}
                onClick={() => setOpened((now) => !now)}
              >
                <span className={styles.caret}>
                  <DisclosureCaret />
                </span>
                <span className={styles.sentence}>
                  <FormattedMessage id={failure.id} values={{ ...failure.values }} />
                </span>
              </LineButton>
            </div>
            {props.actions}
          </div>
        }
      >
        <p className={styles.detail}>
          <FormattedMessage
            id="notice.unknown.code"
            values={{
              code: <code className={styles.code}>{failure.code + parameters.join("")}</code>,
            }}
          />
        </p>
      </Disclosure>
    </div>
  );
}

import type { ReactNode } from "react";
import {
  Disclosure,
  DisclosureCaret,
  FailureIcon,
  InfoIcon,
  LineButton,
  WarningIcon,
} from "@lervo/ui";

import type { NoticeSeverity } from "../notice-sentences";
import styles from "./Notice.module.css";

const icons = { info: InfoIcon, warning: WarningIcon, failure: FailureIcon } as const;

/**
 * A Lervo notice in the conversation (ADE design patterns, "A notice is not a speaker"): Lervo
 * speaking to the person, so it never takes a speaker's shape. It sits on a faint tint of its
 * severity's color and leads with that severity's icon, then its sentence, which names Lervo
 * itself. A notice with `details` is a disclosure: they sit under its sentence inside the tint, so
 * the sentence stays where it was pressed. Details that `folds` say show their beginning while
 * closed, and `opens` is absent where they hold no more than that.
 */
export function Notice(props: {
  severity: NoticeSeverity;
  children: ReactNode;
  role?: "status";
  opens?: { opened: boolean; toggle: () => void } | undefined;
  details?: ReactNode;
  folds?: boolean;
}) {
  const Icon = icons[props.severity];
  const line = (
    <>
      <span className={styles.icon}>
        <Icon size="md" />
      </span>
      <span className={styles.sentence}>{props.children}</span>
    </>
  );
  const pressed =
    props.opens === undefined ? (
      <p className={styles.line}>{line}</p>
    ) : (
      <LineButton
        room="flush"
        width="line"
        expanded={props.opens.opened}
        onClick={props.opens.toggle}
      >
        <span className={styles.line}>
          {line}
          <span className={styles.caret}>
            <DisclosureCaret />
          </span>
        </span>
      </LineButton>
    );
  return (
    <div className={styles.notice} data-severity={props.severity} role={props.role}>
      {/* motion: Fixed parts */}
      {props.details === undefined ? (
        pressed
      ) : (
        <Disclosure open={props.opens?.opened === true} line={pressed} folds={props.folds}>
          <div className={styles.details}>{props.details}</div>
        </Disclosure>
      )}
    </div>
  );
}

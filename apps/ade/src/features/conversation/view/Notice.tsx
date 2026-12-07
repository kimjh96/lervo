import type { ReactNode, Ref } from "react";
import { ChevronDownIcon, FailureIcon, InfoIcon, LineButton, WarningIcon } from "@lervo/ui";

import type { NoticeSeverity } from "./notice-sentences";
import styles from "./Notice.module.css";

const icons = { info: InfoIcon, warning: WarningIcon, failure: FailureIcon } as const;

/**
 * A Lervo notice in the conversation (ADE design patterns, "A notice is not a speaker"): Lervo
 * speaking to the person, so it never takes a speaker's shape. It sits on a faint tint of its
 * severity's color and leads with that severity's icon, then its sentence, which names Lervo
 * itself. A notice that `opens` is pressed to show its `details`, which sit under its sentence
 * inside the tint.
 */
export function Notice({
  ref,
  ...props
}: {
  severity: NoticeSeverity;
  children: ReactNode;
  role?: "status";
  opens?: { opened: boolean; toggle: () => void } | undefined;
  details?: ReactNode;
  ref?: Ref<HTMLDivElement>;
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
  return (
    <div ref={ref} className={styles.notice} data-severity={props.severity} role={props.role}>
      {/* motion: Fixed parts */}
      {props.opens === undefined ? (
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
            <span
              className={styles.caret}
              data-open={props.opens.opened ? "true" : undefined}
              aria-hidden="true"
            >
              <ChevronDownIcon size="sm" />
            </span>
          </span>
        </LineButton>
      )}
      {/* motion: Fixed parts */}
      {props.details === undefined ? null : <div className={styles.details}>{props.details}</div>}
    </div>
  );
}
